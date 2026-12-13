import ApptorTTS
import AVFoundation
import Security
import SwiftUI

// The voice chat: the person speaks, a language model answers, apptor's voice reads the answer, and the person can
// interrupt. Turn-taking (ApptorTTS/VoiceChat) and the system's speech recognition (Speech) run on the device, from
// iOS 26 / macOS 26 on. The language model: the system's (FoundationModels, Apple Intelligence, on the device), Gemini
// over the Vercel AI Gateway, or one in LM Studio (on this computer, or one in the network).

/// Who answers.
enum ChatBrain: String, CaseIterable, Identifiable {
    case apple, gemini, lmStudio
    var id: String { rawValue }
    var label: String {
        switch self {
        case .apple: "Apple"
        case .gemini: "Gemini"
        case .lmStudio: "LM Studio"
        }
    }
    /// what the model is told about where it runs
    var whereItRuns: String {
        switch self {
        case .apple: "Du läufst ganz auf diesem Gerät."
        case .gemini: "Du bist Gemini von Google und läufst im Internet; Spracherkennung und Stimme laufen auf dem Gerät."
        case .lmStudio: "Du läufst in LM Studio auf einem Computer des Nutzers."
        }
    }
}

/// The key of the Vercel AI Gateway: from the environment (AI_GATEWAY_API_KEY, when started from a shell), else as
/// typed into the app once, in the keychain. Never in the app's files.
enum GatewayKey {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "Apptor Demo", kSecAttrAccount as String: "AI_GATEWAY_API_KEY"]
    }
    static var value: String? {
        if let env = ProcessInfo.processInfo.environment["AI_GATEWAY_API_KEY"], !env.isEmpty { return env }
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    static func save(_ key: String) {
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = Data(key.utf8)
        SecItemAdd(q as CFDictionary, nil)
    }
    static func forget() { SecItemDelete(query as CFDictionary) }
}

struct ChatLine: Identifiable, Equatable {
    enum Who { case person, assistant }
    let id = UUID()
    var who: Who
    var text: String
    var interrupted = false
}

/// What the model is told. Apple's small model takes long instructions badly: with the reader's text in them every
/// answer turned to coffee houses, and with the app's description in them it answered "Wie heiße ich?" with its own
/// name. So: the rules for spoken answers (ChatPrompt), one sentence on who it is and the date; the reader's text only
/// with a turn that asks about it (`context`).
enum DemoPrompt {
    static func instructions(_ brain: ChatBrain) -> @Sendable (String) -> String {
        let date = Date().formatted(.dateTime.weekday(.wide).day().month(.wide).year().locale(Locale(identifier: "de_AT")))
        let de = ChatPrompt.de + " Du bist die Sprachassistenz der App Apptor Demo. \(brain.whereItRuns) Heute ist \(date)."
        return { lang in lang == "en" ? ChatPrompt.en : de }
    }

    /// the reader's text, for a turn that mentions it
    static func context(text: String) -> @Sendable (String) -> String? {
        let shown = text.count > 4000 ? String(text.prefix(4000)) + " …" : text
        return { turn in
            let lower = turn.lowercased()
            guard ["text", "artikel", "vorgelesen", "vorlesen"].contains(where: lower.contains) else { return nil }
            return "Der Text, der in der App offen ist:\n" + shown
        }
    }
}

/// The screen for systems without the language model.
struct ChatScreen: View {
    let tts: ApptorTTS
    /// the reader's voice and settings (ContentView)
    @Binding var voice: DemoVoice
    @Binding var settings: VoiceSettings
    /// the reader's text: the model can answer questions about it
    var text: String
    var close: () -> Void

    var body: some View {
        if #available(iOS 26.0, macOS 26.0, *) {
            ChatView(tts: tts, voice: $voice, settings: $settings, text: text, close: close)
        } else {
            VStack(spacing: 12) {
                Text("Das Gespräch braucht iOS 26 oder macOS 26: Sprachmodell und Spracherkennung kommen vom System.")
                    .multilineTextAlignment(.center)
                Button("Zurück zum Vorlesen", action: close)
            }
            .padding()
        }
    }
}

@available(iOS 26.0, macOS 26.0, *)
@MainActor
final class ChatModel: ObservableObject {
    @Published var state = ChatState.off
    @Published var lines: [ChatLine] = []
    /// what the person is saying (live transcript), and the answer as it is written
    @Published var hearing = ""
    @Published var answering = ""
    @Published var ducked = false
    @Published var problem: String?
    @Published var ready = false
    @Published var setup = ""
    @Published var voice = DemoVoice.apptor(.male)
    @Published var brain = ChatBrain(rawValue: UserDefaults.standard.string(forKey: "chatBrain") ?? "") ?? .apple
    /// LM Studio's server and the model there; the models it offers
    @Published var lmURL = UserDefaults.standard.string(forKey: "lmStudioURL") ?? OpenAIDialogue.lmStudio.absoluteString
    @Published var lmModel = UserDefaults.standard.string(forKey: "lmStudioModel") ?? ""
    @Published var lmModels: [String] = []
    @Published var needsKey = false

    private var chat: VoiceChat?
    private var audio: ChatAudio?
    private var tts: ApptorTTS?

    /// The parts of the chat: made once per voice (male, female).
    /// apptor's voice speaks with the reader's settings (accent, melody, pitch, tempo, Vocos); the system voice with
    /// its tempo and pitch
    private var settings = VoiceSettings()

    private var text = ""

    func load(_ tts: ApptorTTS, voice: DemoVoice, settings: VoiceSettings, text: String) async {
        self.tts = tts
        self.voice = voice
        self.settings = settings
        self.text = text
        problem = nil
        needsKey = false
        let dialogue: any Dialogue
        let instructions = DemoPrompt.instructions(brain), context = DemoPrompt.context(text: text)
        switch brain {
        case .apple:
            if case let .unavailable(why) = AppleDialogue.state { problem = why; return }
            dialogue = AppleDialogue(instructions: instructions, context: context)
        case .gemini:
            guard let key = GatewayKey.value else { needsKey = true; problem = "Für Gemini braucht die App den Schlüssel des Vercel AI Gateway."; return }
            dialogue = OpenAIDialogue.gateway(key: key, instructions: instructions, context: context)
        case .lmStudio:
            guard let url = URL(string: lmURL) else { problem = "LM Studio: keine gültige Adresse."; return }
            do { lmModels = try await OpenAIDialogue.models(url: url) } catch {
                lmModels = []
                problem = "LM Studio antwortet nicht unter \(lmURL): starte dort den Server (Developer, Start Server) und lade ein Modell."
                return
            }
            if !lmModels.contains(lmModel) { lmModel = lmModels.first ?? "" }
            guard !lmModel.isEmpty else { problem = "LM Studio hat kein Modell: lade eines in LM Studio."; return }
            UserDefaults.standard.set(lmModel, forKey: "lmStudioModel")
            dialogue = OpenAIDialogue(url: url, model: lmModel, instructions: instructions, context: context)
        }
        do {
            let recognizer = try await AppleRecognizer(locale: Locale(identifier: "de_AT"))
            if await recognizer.assets() != .installed {
                problem = "Die Spracherkennung für Deutsch ist auf diesem Gerät noch nicht geladen (Einstellungen: Tastatur, Diktierfunktion)."
            }
            await recognizer.warmUp()
            let voiceDir = try VoiceResources.bundled().directory
            let vadFile = voiceDir.appendingPathComponent("silero_vad.onnx"), turnDir = voiceDir.appendingPathComponent("flash-turn")
            let files = FileManager.default
            let vad: any Vad = files.fileExists(atPath: vadFile.path) ? try SileroVad(file: vadFile) : EnergyVad()
            let decider: (any Decider)? = files.fileExists(atPath: turnDir.appendingPathComponent("flash-turn.onnx").path) ? try FlashTurn(folder: turnDir) : nil
            let audio = ChatAudio()
            let (events, continuation) = AsyncStream<ChatEvent>.makeStream()
            let chat = VoiceChat(vad: vad, recognizer: recognizer, decider: decider, dialogue: dialogue,
                                 voice: chatVoice(tts), out: audio,
                                 onEvent: { continuation.yield($0) })
            self.chat = chat
            self.audio = audio
            setup = (vad is SileroVad ? "Silero VAD" : "Sprachaktivität nach Pegel") + (decider == nil ? " · Sprecherwechsel nach 1,1 s Stille" : " · flash-turn")
            ready = true
            Task { for await e in events { self.handle(e) } }
        } catch {
            problem = "\(error)"
        }
    }

    private func handle(_ e: ChatEvent) {
        switch e {
        case let .state(s):
            state = s
            if s != .listening { hearing = "" }
        case .speech: break
        case let .partial(text): hearing = text
        case let .user(text, _):
            hearing = ""
            lines.append(ChatLine(who: .person, text: text))
        case let .delta(_, content): answering = content
        case .piece: break
        case let .answer(content, heard, interrupted):
            answering = ""
            let text = interrupted ? heard : content
            if !text.isEmpty { lines.append(ChatLine(who: .assistant, text: text, interrupted: interrupted)) }
        case let .duck(on): ducked = on
        case let .error(message): problem = message
        }
    }

    private func microphoneAllowed() async -> Bool {
        #if os(iOS)
        try? SpokenAudioSession.activateForChat()
        return await AVAudioApplication.requestRecordPermission()
        #else
        return await AVCaptureDevice.requestAccess(for: .audio)
        #endif
    }

    /// The round button: start listening, or stop everything.
    func toggle() async {
        guard let chat, let audio else { return }
        if state != .off {
            await chat.stop()
            audio.stopMicrophone()
            return
        }
        guard await microphoneAllowed() else { problem = "Ohne Mikrofon nur getippt: erlaube es in den Einstellungen."; return }
        do {
            try audio.startMicrophone { chat.hear($0) }
            await chat.start()
            problem = nil
        } catch {
            problem = "Mikrofon: \(error.localizedDescription)"
        }
    }

    func send(_ text: String) async { await chat?.send(text) }
    func interrupt() async { await chat?.interrupt() }

    private func chatVoice(_ tts: ApptorTTS) -> any ChatVoice {
        switch voice {
        case let .apptor(speaker):
            var s = settings
            s.speaker = speaker
            return ApptorVoice(tts: tts, settings: s)
        case .system: return SystemChatVoice(settings: settings)
        }
    }

    /// another language model: the chat is made again (the conversation stays on the screen, the model starts afresh)
    func reload() async {
        guard let tts else { return }
        UserDefaults.standard.set(brain.rawValue, forKey: "chatBrain")
        UserDefaults.standard.set(lmURL, forKey: "lmStudioURL")
        await close()
        await load(tts, voice: voice, settings: settings, text: text)
    }

    func setVoice(_ v: DemoVoice, settings: VoiceSettings) async {
        guard v != voice, let tts else { return }
        await close()
        await load(tts, voice: v, settings: settings, text: text)
    }

    func close() async {
        await chat?.stop()
        audio?.stopMicrophone()
        audio?.engine.stop()
        chat = nil
        audio = nil
        ready = false
        state = .off
    }
}

@available(iOS 26.0, macOS 26.0, *)
struct ChatView: View {
    let tts: ApptorTTS
    @Binding var voice: DemoVoice
    @Binding var settings: VoiceSettings
    let text: String
    var close: () -> Void
    @StateObject private var model = ChatModel()
    @State private var typed = ""
    @State private var key = ""

    private var title: String {
        switch model.state {
        case .off: model.ready ? "Gespräch starten" : "Wird vorbereitet"
        case .listening: "Ich höre zu"
        case .thinking: "Ich denke nach"
        case .speaking: model.ducked ? "Ich höre dich" : "Ich spreche"
        }
    }
    private var hint: String {
        switch model.state {
        case .off: "Tippe auf den Button oder schreib unten"
        case .listening: "Sprich jetzt"
        case .thinking: "Einen Moment"
        case .speaking: "Sprich einfach dazwischen, um zu unterbrechen"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                Button { Task { await model.toggle() } } label: {
                    Image(systemName: model.state == .off ? "mic.fill" : "stop.fill")
                        .font(.title2).foregroundStyle(.white)
                        .frame(width: 60, height: 60)
                        .background(Circle().fill(model.state == .off ? Color.accentColor : Color.red))
                }
                .buttonStyle(.plain)
                .disabled(!model.ready)
                .accessibilityLabel(model.state == .off ? "Gespräch starten" : "Gespräch beenden")
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.headline)
                    Text(hint).font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer()
                if model.state == .speaking || model.state == .thinking {
                    Button("Unterbrechen") { Task { await model.interrupt() } }
                }
                Button { Task { await model.close(); close() } } label: { Label("Vorlesen", systemImage: "text.book.closed") }
            }
            .padding(12)
            if let problem = model.problem {
                Text(problem).font(.callout).foregroundStyle(.red).padding(.horizontal, 12).padding(.bottom, 8)
            }
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(model.lines) { line in
                            bubble(line.text + (line.interrupted ? " ✂" : ""), line.who, live: false).id(line.id)
                        }
                        if !model.hearing.isEmpty { bubble(model.hearing, .person, live: true) }
                        if !model.answering.isEmpty { bubble(model.answering, .assistant, live: true) }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(12)
                }
                .onChange(of: model.lines) { withAnimation { proxy.scrollTo("end") } }
                .onChange(of: model.answering) { proxy.scrollTo("end") }
            }
            Divider()
            HStack {
                TextField("Oder hier tippen …", text: $typed)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit(sendTyped)
                Button("Senden", action: sendTyped).disabled(!model.ready || typed.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .padding(12)
            HStack {
                Picker("Stimme", selection: Binding(get: { model.voice }, set: { setVoice($0) })) {
                    ForEach(DemoVoice.all, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented).fixedSize()
                Text(credit).font(.caption).foregroundStyle(.secondary)
            }
            .padding([.horizontal, .bottom], 12)
            HStack {
                Picker("Sprachmodell", selection: Binding(get: { model.brain }, set: { model.brain = $0; Task { await model.reload() } })) {
                    ForEach(ChatBrain.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented).fixedSize()
                switch model.brain {
                case .apple: EmptyView()
                case .gemini:
                    if model.needsKey {
                        SecureField("Schlüssel (AI_GATEWAY_API_KEY)", text: $key).textFieldStyle(.roundedBorder).onSubmit(saveKey)
                        Button("Sichern", action: saveKey).disabled(key.isEmpty)
                    } else {
                        Button("Schlüssel vergessen") { GatewayKey.forget(); Task { await model.reload() } }.font(.caption)
                    }
                case .lmStudio:
                    TextField("Adresse", text: $model.lmURL).textFieldStyle(.roundedBorder).frame(maxWidth: 220)
                        .onSubmit { Task { await model.reload() } }
                    if !model.lmModels.isEmpty {
                        Picker("Modell", selection: Binding(get: { model.lmModel }, set: { model.lmModel = $0; Task { await model.reload() } })) {
                            ForEach(model.lmModels, id: \.self) { Text($0).tag($0) }
                        }
                        .frame(maxWidth: 260)
                    }
                    Button("Neu laden") { Task { await model.reload() } }
                }
            }
            .padding([.horizontal, .bottom], 12)
        }
        .task { await model.load(tts, voice: voice, settings: settings, text: text) }
    }

    /// as in the reader: apptor's other voice starts from its defaults (tempo and Vocos stay); back in the reader the
    /// choice is kept
    private func setVoice(_ v: DemoVoice) {
        voice = v
        if case let .apptor(speaker) = v { settings = VoiceSettings(speaker: speaker, speed: settings.speed, vocos: settings.vocos) }
        Task { await model.setVoice(v, settings: settings) }
    }

    private var credit: String {
        let llm = switch model.brain {
        case .apple: "Sprachmodell des Systems, auf dem Gerät"
        case .gemini: "Gemini über das Vercel AI Gateway"
        case .lmStudio: "LM Studio" + (model.lmModel.isEmpty ? "" : ": \(model.lmModel)")
        }
        return "\(llm); Spracherkennung des Systems. \(model.setup)"
    }

    private func saveKey() {
        let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !k.isEmpty else { return }
        GatewayKey.save(k)
        key = ""
        Task { await model.reload() }
    }

    private func sendTyped() {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, model.ready else { return }
        typed = ""
        Task { await model.send(text) }
    }

    private func bubble(_ text: String, _ who: ChatLine.Who, live: Bool) -> some View {
        HStack {
            if who == .person { Spacer(minLength: 40) }
            Text(text)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .foregroundStyle(who == .person ? Color.white : Color.primary)
                .background(RoundedRectangle(cornerRadius: 14).fill(who == .person ? Color.accentColor : Color.gray.opacity(0.18)))
                .opacity(live ? 0.6 : 1)
                .textSelection(.enabled)
            if who == .assistant { Spacer(minLength: 40) }
        }
    }
}
