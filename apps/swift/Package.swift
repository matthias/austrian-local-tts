// swift-tools-version: 6.0
// ApptorTTS: apptor-tiny-tts-at (Austrian German speech, 24 kHz) on iOS and macOS, offline, with the web version's
// front end (numbers, dates, letters-to-phonemes model, Austrian readings, dictionaries). Runs the same ONNX files as
// the web version through ONNX Runtime (CPU). Run scripts/fetch-onnxruntime.sh once to make Vendor/onnxruntime.xcframework.
import PackageDescription

let package = Package(
    name: "ApptorTTS",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "ApptorTTS", targets: ["ApptorTTS"]),
        .executable(name: "apptor-say", targets: ["apptor-say"]),
        .executable(name: "apptor-chat", targets: ["apptor-chat"]),
    ],
    targets: [
        .binaryTarget(name: "onnxruntime", path: "Vendor/onnxruntime.xcframework"),
        .target(
            name: "ApptorTTS",
            dependencies: ["onnxruntime"],
            linkerSettings: [.linkedLibrary("c++"), .linkedLibrary("sqlite3"), .linkedLibrary("z"),
                            .linkedFramework("CoreML", .when(platforms: [.iOS]))]
        ),
        .executableTarget(name: "apptor-say", dependencies: ["ApptorTTS"]),
        .executableTarget(name: "apptor-chat", dependencies: ["ApptorTTS"]),
        .testTarget(name: "ApptorTTSTests", dependencies: ["ApptorTTS"]),   // reads core/tests/ of this repository
    ]
)
