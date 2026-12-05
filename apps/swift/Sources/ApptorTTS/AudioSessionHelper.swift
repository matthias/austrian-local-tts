import AVFoundation

/// An audio session setup for spoken audio, for apps that do not set one up themselves. The library never calls it;
/// an app that owns its session (Talky Walky) does its own and ignores this.
public enum SpokenAudioSession {
    #if os(iOS)
    /// .playback / .spokenAudio: plays with the silent switch on and in the background (with the audio background
    /// mode); duckOthers lowers other apps' audio (music, podcasts) while speaking, and interruptSpokenAudio pauses
    /// other spoken audio. Call `deactivate()` after speaking so ducked audio comes back up.
    public static func activate(duckOthers: Bool = true) throws {
        let s = AVAudioSession.sharedInstance()
        var options: AVAudioSession.CategoryOptions = [.allowBluetoothA2DP]
        if duckOthers { options.formUnion([.duckOthers, .interruptSpokenAudioAndMixWithOthers]) }
        try s.setCategory(.playback, mode: .spokenAudio, options: options)
        try s.setActive(true)
    }

    public static func deactivate() throws {
        try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    #else
    public static func activate(duckOthers: Bool = true) throws {}
    public static func deactivate() throws {}
    #endif
}
