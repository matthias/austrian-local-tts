import ApptorTTS
import AVFoundation
import SwiftUI

// The voice chat: the person speaks, the system's language model answers, apptor's voice reads the answer, and the
// person can interrupt. Everything runs on the device: turn-taking (ApptorTTS/VoiceChat), the system's speech
// recognition (Speech) and language model (FoundationModels, Apple Intelligence), from iOS 26 / macOS 26 on.

struct ChatLine: Identifiable, Equatable {
    enum Who { case person, assistant }
    let id = UUID()
    var who: Who
    var text: String
    var interrupted = false
}

/// The screen for systems without the language model.
struct ChatScreen: View {
    let tts: ApptorTTS
    var close: () -> Void

    var body: some View {
        if #available(iOS 26.0, macOS 26.0, *) {
            ChatView(tts: tts, close: close)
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

    private var chat: VoiceChat?
    private var audio: ChatAudio?
    private var tts: ApptorTTS?

    /// The parts of the chat: made once per voice (male, female).
    func load(_ tts: ApptorTTS) async {
        self.tts = tts
        problem = nil
        if case let .unavailable(why) = AppleDialogue.state { problem = why; return }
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
            let chat = VoiceChat(vad: vad, recognizer: recognizer, decider: decider, dialogue: AppleDialogue(),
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
        case let .apptor(speaker): ApptorVoice(tts: tts, settings: VoiceSettings(speaker: speaker))
        case .system: SystemChatVoice()
        }
    }

    func setVoice(_ v: DemoVoice) async {
        guard v != voice, let tts else { return }
        voice = v
        await close()
        await load(tts)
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
    var close: () -> Void
    @StateObject private var model = ChatModel()
    @State private var typed = ""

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
                Picker("Stimme", selection: Binding(get: { model.voice }, set: { v in Task { await model.setVoice(v) } })) {
                    ForEach(DemoVoice.all, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented).frame(maxWidth: 320)
                Text("Sprachmodell und Spracherkennung des Systems, auf dem Gerät. \(model.setup)")
                    .font(.caption).foregroundStyle(.secondary)
            }
            .padding([.horizontal, .bottom], 12)
        }
        .task { await model.load(tts) }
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
