import Foundation

// The dialogue with any OpenAI-compatible /chat/completions stream: the Vercel AI Gateway (Gemini and others), LM Studio,
// Ollama, llama.cpp, OpenAI. A port of openAIDialogue in core/src/voice-chat/backends.ts.

public struct OpenAIDialogue: Dialogue {
    public enum Failure: Error, LocalizedError {
        case http(Int, String)
        public var errorDescription: String? {
            switch self { case let .http(code, body): "Sprachmodell: HTTP \(code) \(body)" }
        }
    }

    /// e.g. https://ai-gateway.vercel.sh/v1 or http://127.0.0.1:1234/v1 (LM Studio); /chat/completions is added
    public var url: URL
    public var model: String
    public var key: String?
    private let instructions: @Sendable (String) -> String
    private let context: (@Sendable (String) -> String?)?
    /// more fields of the request, e.g. ["reasoning_effort": "none"]
    private let extra: [String: any Sendable]

    /// instructions and context as in AppleDialogue: the system prompt for a language, and text to give the model with
    /// the person's last turn only (not kept in the history)
    public init(url: URL, model: String, key: String? = nil, instructions: @escaping @Sendable (String) -> String = ChatPrompt.text,
                context: (@Sendable (String) -> String?)? = nil, extra: [String: any Sendable] = [:]) {
        self.url = url; self.model = model; self.key = key
        self.instructions = instructions; self.context = context; self.extra = extra
    }

    /// The Vercel AI Gateway with the key (AI_GATEWAY_API_KEY), the model the web chat uses, without reasoning.
    public static func gateway(key: String, model: String = "google/gemini-3.5-flash-lite",
                               instructions: @escaping @Sendable (String) -> String = ChatPrompt.text,
                               context: (@Sendable (String) -> String?)? = nil) -> OpenAIDialogue {
        OpenAIDialogue(url: URL(string: "https://ai-gateway.vercel.sh/v1")!, model: model, key: key, instructions: instructions,
                       context: context, extra: ["reasoning_effort": "none"])
    }

    /// LM Studio's server (Developer, Start Server) on this computer
    public static let lmStudio = URL(string: "http://127.0.0.1:1234/v1")!

    /// The models a server offers (/models), e.g. the ones LM Studio has loaded or can load.
    public static func models(url: URL, key: String? = nil) async throws -> [String] {
        var request = URLRequest(url: url.appendingPathComponent("models"), timeoutInterval: 5)
        if let key { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        let (data, response) = try await URLSession.shared.data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else { throw Failure.http(code, String(decoding: data.prefix(200), as: UTF8.self)) }
        let list = (try JSONSerialization.jsonObject(with: data) as? [String: Any])?["data"] as? [[String: Any]] ?? []
        return list.compactMap { $0["id"] as? String }
    }

    private func request(_ history: [ChatMessage], _ lang: String) throws -> URLRequest {
        var messages: [[String: String]] = []
        let system = instructions(lang)
        if !system.isEmpty { messages.append(["role": "system", "content": system]) }
        for (i, m) in history.enumerated() {
            var content = m.content
            if i == history.count - 1, m.role == .user, let more = context?(m.content) { content += "\n\n" + more }
            messages.append(["role": m.role.rawValue, "content": content])
        }
        var body: [String: Any] = ["model": model, "stream": true, "messages": messages]
        for (k, v) in extra { body[k] = v }
        var request = URLRequest(url: url.appendingPathComponent("chat/completions"), timeoutInterval: 60)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let key, !key.isEmpty { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    public func reply(history: [ChatMessage], lang: String) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await URLSession.shared.bytes(for: self.request(history, lang))
                    let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                    if code != 200 {
                        var body = Data()
                        for try await b in bytes { body.append(b); if body.count >= 200 { break } }
                        throw Failure.http(code, String(decoding: body, as: UTF8.self))
                    }
                    // reasoning (reasoning_content, or <think> in the text) is not spoken
                    var thinking = false, pending = ""
                    for try await line in bytes.lines {
                        guard line.hasPrefix("data:") else { continue }
                        let data = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                        if data == "[DONE]" { break }
                        guard let json = try? JSONSerialization.jsonObject(with: Data(data.utf8)) as? [String: Any],
                              let choice = (json["choices"] as? [[String: Any]])?.first,
                              let delta = choice["delta"] as? [String: Any], var text = delta["content"] as? String, !text.isEmpty
                        else { continue }
                        text = pending + text; pending = ""
                        var out = ""
                        while !text.isEmpty {
                            let tag = thinking ? "</think>" : "<think>"
                            guard let at = text.range(of: tag) else {
                                // a tag may be split over two deltas: keep a possible start of one
                                let keep = (1..<tag.count).reversed().first { text.hasSuffix(tag.prefix($0)) } ?? 0
                                if !thinking { out += text.dropLast(keep) }
                                pending = String(text.suffix(keep))
                                break
                            }
                            if !thinking { out += text[..<at.lowerBound] }
                            thinking.toggle()
                            text = String(text[at.upperBound...])
                        }
                        if !out.isEmpty { continuation.yield(out) }
                    }
                    if !pending.isEmpty && !thinking { continuation.yield(pending) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: Task.isCancelled ? CancellationError() : error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
