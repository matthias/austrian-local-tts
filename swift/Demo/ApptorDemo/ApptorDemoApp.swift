import ApptorTTS
import SwiftUI

@main
struct ApptorDemoApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
        #if os(macOS)
        .defaultSize(width: 900, height: 760)
        #endif
    }
}

/// Loads the voice once from the app bundle (Voice folder: swift/scripts/prepare-voice.sh).
@MainActor
final class VoiceModel: ObservableObject {
    @Published var player: SpeechPlayer?
    @Published var status = "Stimme wird geladen"

    func load() async {
        guard player == nil else { return }
        do {
            let tts = try await ApptorTTS.load(resources: try VoiceResources.bundled())
            player = SpeechPlayer(tts: tts, settings: VoiceSettings())
            status = String(format: "Bereit (geladen in %.2f s)", tts.loadSeconds)
        } catch {
            status = "Fehler: \(error)"
        }
    }
}
