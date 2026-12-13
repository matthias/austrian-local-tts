import ApptorTTS
import SwiftUI

let article = """
Die Wiener Kaffeehauskultur
Von der Redaktion · 3. März 2024
Wer in Wien ein Kaffeehaus betritt, bestellt selten einfach nur einen Kaffee. Man wählt zwischen Melange, Einspänner und kleinem Braunen, und der Ober bringt dazu ganz selbstverständlich ein Glas Wasser. Seit 2011 zählt die Wiener Kaffeehauskultur zum immateriellen Kulturerbe der UNESCO.
Das erste Kaffeehaus der Stadt soll 1685 eröffnet haben. Die Legende erzählt von Säcken voller Bohnen, die nach der Belagerung von 1683 zurückblieben; belegt ist davon wenig. Sicher ist: Um 1900 trafen sich hier Schriftsteller, Maler und Musiker, oft stundenlang bei einer einzigen Tasse.
Was auf den Tisch kommt
eine Melange, also Espresso mit heißer Milch und Milchschaum,
ein Einspänner im Glas mit viel Schlagobers,
dazu ein Stück Sachertorte um 5,90 Euro.
Zeitungen hängen an hölzernen Haltern, und niemand drängt zum Gehen. Genau das macht den Reiz aus: Das Kaffeehaus ist ein öffentliches Wohnzimmer, in dem man allein sein darf, ohne einsam zu sein.
Nach einem Topfenstrudel geht es über die Mariahilferstraße zum Stephansdom. Die Kirchengasse ist wegen Arbeiten an der Kanalisation gesperrt; die Straßenbahn hält am Stephansplatz.
"""

struct ContentView: View {
    @StateObject private var voice = VoiceModel()
    @State private var chat = false
    /// voice and settings: the same for reading and for the chat
    @State private var voiceChoice = DemoVoice.apptor(.male)
    @State private var settings = VoiceSettings()          // male, tempo 1,0×, as the web widget
    /// the text to read; the chat knows it too
    @State private var text = article

    var body: some View {
        Group {
            if let player = voice.player {
                if chat { ChatScreen(tts: player.tts, voice: $voiceChoice, settings: $settings, text: text) { chat = false } }
                else { ReaderView(player: player, voice: $voiceChoice, settings: $settings, text: $text) { chat = true } }
            } else {
                ProgressView(voice.status).padding()
            }
        }
        .task { await voice.load() }
    }
}

struct ReaderView: View {
    @ObservedObject var player: SpeechPlayer
    /// apptor male or female, or the system's voice (SystemVoice.swift)
    @Binding var voice: DemoVoice
    @Binding var settings: VoiceSettings
    @Binding var text: String
    /// to the voice chat (ChatView.swift)
    var openChat: () -> Void = {}
    @State private var editing = false
    @StateObject private var system = SystemReader()

    private var usesSystem: Bool { voice == .system }
    private var state: SpeechPlayer.State { usesSystem ? system.state : player.state }
    private var currentSentence: Int? { usesSystem ? system.currentSentence : player.currentSentence }
    private var playingSentences: [Sentence] { usesSystem ? system.sentences : player.sentences }

    private func stopBoth() {
        player.stop()
        system.stop()
    }

    var body: some View {
        #if os(macOS)
        HSplitView {
            reader.frame(minWidth: 420, maxHeight: .infinity, alignment: .top)
            controls.frame(width: 280).padding().frame(maxHeight: .infinity, alignment: .top)
        }
        #else
        NavigationStack {
            reader
                .safeAreaPadding(.bottom, ReaderView.collapsed)    // the last sentence can scroll above the drawer
                .navigationTitle("apptor-tiny-tts-at")
                .navigationBarTitleDisplayMode(.inline)
        }
        // the controls as a drawer that stays: collapsed it shows play/pause and stop, pulled up the voice settings;
        // the text behind it stays tappable
        .sheet(isPresented: .constant(true)) {
            drawer
                .presentationDetents([.height(ReaderView.collapsed), .medium, .large], selection: $detent)
                .presentationDragIndicator(.visible)
                .presentationBackgroundInteraction(.enabled(upThrough: .medium))
                .presentationContentInteraction(.scrolls)
                .interactiveDismissDisabled()
        }
        #endif
    }

    #if os(iOS)
    static let collapsed: CGFloat = 96
    @State private var detent: PresentationDetent = .height(ReaderView.collapsed)

    private var drawer: some View {
        VStack(spacing: 0) {
            HStack {
                transport
                Spacer()
                Button {
                    withAnimation { detent = detent == .height(ReaderView.collapsed) ? .medium : .height(ReaderView.collapsed) }
                } label: {
                    Image(systemName: detent == .height(ReaderView.collapsed) ? "slider.horizontal.3" : "chevron.down")
                        .font(.title3)
                }
                .accessibilityLabel(detent == .height(ReaderView.collapsed) ? "Einstellungen" : "Einstellungen schließen")
            }
            .padding(.horizontal, 20).padding(.top, 22).padding(.bottom, 12)
            ScrollView { voiceSettings.padding(20) }
                .opacity(detent == .height(ReaderView.collapsed) ? 0 : 1)    // collapsed: only play/pause and stop
                .animation(.easeInOut(duration: 0.2), value: detent)
        }
    }
    #endif

    // ---------------------------------------------------------------- the text, sentence by sentence

    private var reader: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Button(editing ? "Fertig" : "Text bearbeiten") {
                    if !editing { stopBoth() }
                    editing.toggle()
                }
                Button { stopBoth(); openChat() } label: { Label("Gespräch", systemImage: "bubble.left.and.bubble.right") }
                Spacer()
                if !usesSystem, let d = player.firstAudioDelay {
                    Text(String(format: "erstes Audio nach %.0f ms", d * 1000)).font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(12)
            if editing {
                TextEditor(text: $text).font(.body).padding(.horizontal, 8)
            } else {
                sentenceList
            }
        }
    }

    private var shownSentences: [Sentence] {
        playingSentences.isEmpty ? player.tts.sentences(in: text) : playingSentences
    }

    private var sentenceList: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 4) {
                    ForEach(shownSentences, id: \.index) { s in
                        Text(s.text)
                            .font(.system(size: 18, design: .serif))
                            .padding(.horizontal, 6).padding(.vertical, 3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(RoundedRectangle(cornerRadius: 6)
                                .fill(currentSentence == s.index ? Color.yellow.opacity(0.35) : Color.clear))
                            .padding(.top, s.pauseBefore > 0.3 ? 12 : 0)
                            .contentShape(Rectangle())
                            .onTapGesture { readFrom(s.index) }
                            .id(s.index)
                    }
                }
                .padding(12)
            }
            .onChange(of: currentSentence) { _, i in
                if let i { withAnimation { proxy.scrollTo(i, anchor: .center) } }
            }
        }
    }

    private func readFrom(_ index: Int) {
        if playingSentences.isEmpty || state == .idle || state == .finished {
            start(from: index)
        } else if usesSystem {
            system.jump(to: index)
        } else {
            player.jump(to: index)
        }
    }

    private func start(from index: Int = 0) {
        try? SpokenAudioSession.activate()
        if usesSystem {
            system.play(player.tts.sentences(in: text), from: index, settings: settings)
        } else {
            player.settings = settings
            player.play(text, from: index)
        }
    }

    // ---------------------------------------------------------------- controls

    private var controls: some View {
        VStack(alignment: .leading, spacing: 14) {
            transport
            voiceSettings
        }
    }

    private var transport: some View {
        HStack {
            Button(action: playPause) {
                Label(state == .playing ? "Pause" : state == .paused ? "Weiter" : "Vorlesen",
                      systemImage: state == .playing ? "pause.fill" : "play.fill")
                    .frame(minWidth: 110)
            }
            .buttonStyle(.borderedProminent)
            Button("Stopp", systemImage: "stop.fill") { stopBoth() }.disabled(state == .idle)
        }
    }

    private var voiceSettings: some View {
        VStack(alignment: .leading, spacing: 14) {
            Picker("Stimme", selection: Binding(get: { voice }, set: { setVoice($0) })) {
                ForEach(DemoVoice.all, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
            tempo
            if !usesSystem {
                slider("Akzent", \.accent, 0...1, 0.05, percent: true)
                slider("Melodie", \.melody, 0.2...1.5, 0.05)
            }
            slider("Tonhöhe (Halbtöne)", \.pitch, -6...6, 0.5)
            if !usesSystem {
                Toggle("Vocos-Nachfilter", isOn: Binding(get: { settings.vocos }, set: { settings.vocos = $0; apply() }))
            }
            Button("Standard der Stimme") { setSpeaker(settings.speaker) }
            if case let .failed(message) = state { Text(message).foregroundStyle(.red).font(.caption) }
            if usesSystem {
                Text("Stimme: \(SystemVoice.best()?.name ?? "System") von Apple, Systemstimme (de-DE). Laden: Einstellungen, Bedienungshilfen, Vorlesen & Sprechen, Systemstimme, Stimmen verwalten.")
                    .font(.caption2).foregroundStyle(.secondary)
            }
            Text("Synthetische Stimme. Tippe auf einen Satz, um dort weiterzulesen.")
                .font(.caption).foregroundStyle(.secondary)
            Text("Stimme: [apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at) von [apptor](https://apptor.at) (Apache-2.0, Vocos MIT) · ONNX Runtime (Microsoft, MIT) · Wörterbücher: Wiktionary (CC BY-SA 4.0), CMU Pronouncing Dictionary (BSD), SALB Leo (BSD) · [austrian-local-tts](https://github.com/matthias/austrian-local-tts)")
                .font(.caption2).foregroundStyle(.secondary)
        }
    }

    /// The web widget's tempo: Langsamer / 1,0× / Schneller in steps of 0.1 (0,7–1,6×), presets Langsam, Normal, Schnell.
    private var tempo: some View {
        let tempos = VoiceSettings.tempos
        let i = tempos.firstIndex { abs($0 - settings.speed) < 0.01 } ?? tempos.firstIndex(of: 1)!
        return VStack(alignment: .leading, spacing: 6) {
            Text("Tempo")
            HStack {
                Button { setSpeed(tempos[max(0, i - 1)]) } label: { Label("Langsamer", systemImage: "tortoise") }
                    .disabled(i == 0)
                Spacer()
                Text(settings.speed, format: .number.precision(.fractionLength(1))).monospacedDigit()
                    + Text("×")
                Spacer()
                Button { setSpeed(tempos[min(tempos.count - 1, i + 1)]) } label: { Label("Schneller", systemImage: "hare") }
                    .disabled(i == tempos.count - 1)
            }
            HStack {
                ForEach(VoiceSettings.presets, id: \.speed) { p in
                    let on = abs(p.speed - settings.speed) < 0.01
                    Button(p.name) { setSpeed(p.speed) }
                        .buttonStyle(.bordered)
                        .tint(on ? .accentColor : .secondary)
                        .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }
    }

    private func setSpeed(_ speed: Float) {
        settings.speed = speed
        apply()
    }

    private func slider(_ title: String, _ key: WritableKeyPath<VoiceSettings, Float>, _ range: ClosedRange<Float>,
                        _ step: Float, percent: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(title)
                Spacer()
                Group {
                    if percent { Text(settings[keyPath: key], format: .percent.precision(.fractionLength(0))) }
                    else { Text(settings[keyPath: key], format: .number.precision(.fractionLength(step < 0.1 ? 2 : 1))) }
                }
                .monospacedDigit().foregroundStyle(.secondary)
            }
            Slider(value: Binding(get: { settings[keyPath: key] }, set: { settings[keyPath: key] = $0 }), in: range, step: step) { editing in
                if !editing { apply() }
            }
        }
    }

    private func setSpeaker(_ speaker: Speaker) {
        let speed = settings.speed, vocos = settings.vocos
        settings = VoiceSettings(speaker: speaker, speed: speed, vocos: vocos)
        apply()
    }

    private func apply() {
        if usesSystem { system.update(settings) } else { player.update(settings) }
    }

    private func setVoice(_ v: DemoVoice) {
        guard v != voice else { return }
        let wasPlaying = state == .playing, at = currentSentence ?? 0
        stopBoth()
        voice = v
        if case let .apptor(speaker) = v { setSpeaker(speaker) }
        if wasPlaying { start(from: at) }
    }

    private func playPause() {
        switch state {
        case .playing: if usesSystem { system.pause() } else { player.pause() }
        case .paused: if usesSystem { system.resume() } else { player.resume() }
        default:
            editing = false
            start()
        }
    }
}
