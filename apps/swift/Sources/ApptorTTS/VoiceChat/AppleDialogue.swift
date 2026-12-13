import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

// The dialogue with the language model that comes with the system (Apple Intelligence, the FoundationModels framework):
// on the device, no download, no account, no server. macOS 26 / iOS 26 and a device with Apple Intelligence switched on.

/// What the assistant is told before the conversation. The voice reads standard German with an Austrian colour; dialect
/// spellings ("a" for "ein", "net", "gscheit") it reads like a German reading Austrian, so the model is told to write
/// standard German. Kept short and without examples or signs: the system's small model repeats them in its answers
/// (told that an interrupted answer ends in "…", it ends every answer in "…").
public enum ChatPrompt {
    public static let de = "Du bist ein freundlicher Sprachassistent. Deine Antworten werden vorgelesen: antworte so, wie man spricht, kurz, " +
        "meist in ein bis drei Sätzen. Schreib immer Hochdeutsch, nie Dialekt. Kein Markdown, keine Listen, keine Tabellen, keine Emojis, " +
        "keine Links."
    public static let en = "You are a friendly voice assistant. Your answers are read aloud: answer the way people speak, briefly, mostly in " +
        "one to three sentences. No markdown, lists, tables, emojis or links."
    public static func text(_ lang: String) -> String { lang == "en" ? en : de }
}

public enum AppleModelState: Sendable, Equatable {
    case available
    /// no FoundationModels on this system (before macOS 26 / iOS 26), a device without Apple Intelligence, Apple
    /// Intelligence switched off, or the model still downloading
    case unavailable(String)
}

#if canImport(FoundationModels)
@available(macOS 26.0, iOS 26.0, *)
public final class AppleDialogue: Dialogue, @unchecked Sendable {
    private let model = SystemLanguageModel.default
    private let instructions: @Sendable (String) -> String
    private let context: (@Sendable (String) -> String?)?
    private let options: GenerationOptions
    /// the history is cut to about this many characters (the model's window is 8192 tokens, answer included)
    public let maxCharacters: Int
    private let lock = NSLock()
    private var prepared: (key: [ChatMessage], lang: String, session: LanguageModelSession)?

    public static var state: AppleModelState {
        switch SystemLanguageModel.default.availability {
        case .available: return .available
        case .unavailable(.deviceNotEligible): return .unavailable("Dieses Gerät hat kein Apple Intelligence.")
        case .unavailable(.appleIntelligenceNotEnabled): return .unavailable("Apple Intelligence ist in den Einstellungen ausgeschaltet.")
        case .unavailable(.modelNotReady): return .unavailable("Das Sprachmodell des Systems wird noch geladen.")
        case .unavailable: return .unavailable("Das Sprachmodell des Systems ist nicht verfügbar.")
        }
    }

    /// instructions: the system prompt for a language ("de", "en"); default ChatPrompt. Keep it short: with more
    /// facts in it the system's small model mixes them into every answer and stops calling tools.
    /// context: for the person's last turn, text to give the model with it (e.g. a document the turn asks about); it
    /// goes with this turn only, not into the history.
    public init(instructions: @escaping @Sendable (String) -> String = ChatPrompt.text,
                context: (@Sendable (String) -> String?)? = nil, temperature: Double? = nil,
                maximumResponseTokens: Int? = 400, maxCharacters: Int = 9000) {
        self.instructions = instructions
        self.context = context
        self.maxCharacters = maxCharacters
        options = GenerationOptions(temperature: temperature, maximumResponseTokens: maximumResponseTokens)
    }

    /// Turns of the same side in a row (an interrupted answer nobody heard leaves two of the person's) become one, and
    /// the oldest go when the history is longer than maxCharacters.
    private func fit(_ history: [ChatMessage], _ limit: Int) -> [ChatMessage] {
        var merged: [ChatMessage] = []
        for m in history {
            if let last = merged.last, last.role == m.role { merged[merged.count - 1].content += "\n" + m.content } else { merged.append(m) }
        }
        var size = merged.reduce(0) { $0 + $1.content.count }
        while merged.count > 1 && size > limit { size -= merged.removeFirst().content.count }
        if merged.first?.role == .assistant && merged.count > 1 { merged.removeFirst() }
        return merged
    }

    private func session(_ prior: [ChatMessage], _ lang: String) -> LanguageModelSession {
        let ready: LanguageModelSession? = lock.withLock {
            guard let p = prepared, p.key == prior, p.lang == lang else { return nil }
            prepared = nil
            return p.session
        }
        if let ready { return ready }
        var entries: [Transcript.Entry] = [.instructions(Transcript.Instructions(segments: [.text(.init(content: instructions(lang)))], toolDefinitions: []))]
        for m in prior {
            let segments: [Transcript.Segment] = [.text(.init(content: m.content))]
            entries.append(m.role == .user ? .prompt(Transcript.Prompt(segments: segments)) : .response(Transcript.Response(assetIDs: [], segments: segments)))
        }
        return LanguageModelSession(model: model, transcript: Transcript(entries: entries))
    }

    /// A session with this history, loaded, for the next reply.
    public func prepare(history: [ChatMessage], lang: String) async {
        let prior = fit(history, maxCharacters)
        if prior.last?.role == .user { return }   // an answer to this is about to be asked for
        let s = session(prior, lang)
        s.prewarm()
        lock.withLock { prepared = (prior, lang, s) }
    }

    public func reply(history: [ChatMessage], lang: String) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                var limit = self.maxCharacters
                while true {
                    let turns = self.fit(history, limit)
                    guard let last = turns.last, last.role == .user else { continuation.finish(); return }
                    let session = self.session(Array(turns.dropLast()), lang)
                    let prompt = self.context?(last.content).map { last.content + "\n\n" + $0 } ?? last.content
                    var sent = ""
                    do {
                        for try await snapshot in session.streamResponse(to: prompt, options: self.options) {
                            let text = snapshot.content   // the answer so far
                            if text.hasPrefix(sent) { continuation.yield(String(text.dropFirst(sent.count))); sent = text }
                        }
                        continuation.finish()
                        return
                    } catch let LanguageModelSession.GenerationError.exceededContextWindowSize(context) where sent.isEmpty && limit > 1500 {
                        _ = context
                        limit /= 2   // the history was longer than the characters suggested: again with half of it
                    } catch {
                        continuation.finish(throwing: Task.isCancelled ? CancellationError() : error)
                        return
                    }
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
#endif
