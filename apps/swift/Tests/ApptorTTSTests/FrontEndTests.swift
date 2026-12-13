import Foundation
import XCTest
@testable import ApptorTTS

/// The voice folder: $APPTOR_VOICE, else apps/swift/Demo/Voice (scripts/prepare-voice.sh).
func voiceDirectory() throws -> URL {
    if let p = ProcessInfo.processInfo.environment["APPTOR_VOICE"] { return URL(fileURLWithPath: p) }
    let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../Demo/Voice").standardized
    guard FileManager.default.fileExists(atPath: dir.appendingPathComponent("apptor-tiny-tts-at.fast.onnx").path) else {
        throw XCTSkip("no voice folder at \(dir.path): run apps/swift/scripts/prepare-voice.sh")
    }
    return dir
}

private struct Reference: Decodable {
    struct Piece: Decodable { let symbols: [String]; let stress: [Int64] }
    struct SentenceRef: Decodable { let sentence: String; let spoken: String; let pieces: [Piece] }
    struct Setting: Decodable { let dictionaries: Bool; let accent: Float; let texts: [[SentenceRef]] }
    let settings: [Setting]
}

private struct Inputs: Decodable { let texts: [String] }

final class FrontEndTests: XCTestCase {
    /// core/tests/ of this repository: the texts and the JavaScript front end's output for them (make-reference.ts).
    private func resource(_ name: String) throws -> Data {
        try Data(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../core/tests/\(name)").standardized)
    }

    /// The Swift front end gives the same model input as the web version (reference.json, from make-reference.ts),
    /// symbol for symbol and stress for stress, for every sentence and piece; and the same text after spokenDates.
    func testSameAsWebVersion() throws {
        let dir = try voiceDirectory()
        let ref = try JSONDecoder().decode(Reference.self, from: try resource("reference.json"))
        let texts = try JSONDecoder().decode(Inputs.self, from: try resource("sentences.json")).texts
        var mismatches: [String] = []
        var pieces = 0
        for setting in ref.settings {
            var options = ApptorOptions()
            options.warmUp = false
            options.loadVocos = false
            let tts = try ApptorTTS(resources: VoiceResources(directory: dir, dictionaries: setting.dictionaries ? dir : nil),
                                    options: options)
            for (t, text) in texts.enumerated() {
                let got = try tts.phonemes(text, accent: setting.accent)
                let want = setting.texts[t]
                let label = "dictionaries \(setting.dictionaries), accent \(setting.accent), text \(t)"
                let gotSentences = tts.sentences(in: text).map(\.text)
                if gotSentences != want.map(\.sentence) {
                    mismatches.append("\(label): sentences \(gotSentences) != \(want.map(\.sentence))")
                    continue
                }
                for (s, sentence) in want.enumerated() {
                    let spoken = spokenDates(speakable(sentence.sentence).jsTrim, austrian: setting.accent >= 0.5)
                    if spoken != sentence.spoken {
                        mismatches.append("\(label), sentence \(s): spoken \"\(spoken)\", web \"\(sentence.spoken)\"")
                    }
                    let g = got[s]
                    if g.count != sentence.pieces.count {
                        mismatches.append("\(label), sentence \(s): \(g.count) pieces, web \(sentence.pieces.count)")
                        continue
                    }
                    for (k, p) in sentence.pieces.enumerated() {
                        pieces += 1
                        if g[k].symbols != p.symbols || g[k].stress != p.stress {
                            mismatches.append("""
                                \(label), sentence \(s) piece \(k) "\(sentence.sentence)":
                                  swift \(zip(g[k].symbols, g[k].stress).map { "\($0)\($1 == 1 ? "ˈ" : $1 == 2 ? "ˌ" : "")" }.joined(separator: " "))
                                  web   \(zip(p.symbols, p.stress).map { "\($0)\($1 == 1 ? "ˈ" : $1 == 2 ? "ˌ" : "")" }.joined(separator: " "))
                                """)
                        }
                    }
                }
            }
        }
        print("front end: \(pieces) pieces compared, \(mismatches.count) differ")
        XCTAssert(mismatches.isEmpty, mismatches.joined(separator: "\n"))
    }

    func testNumbers() {
        XCTAssertEqual(cardinal("2011"), "zweitausendelf")
        XCTAssertEqual(cardinal("1000000"), "eine Million")
        XCTAssertEqual(cardinal("2500000001"), "zwei Milliarden fünfhundert Millionen eins")
        XCTAssertEqual(ordinal("3"), "dritte")
        XCTAssertEqual(ordinal("21"), "einundzwanzigste")
        XCTAssertEqual(year("1685"), "sechzehnhundertfünfundachtzig")
    }

    func testSentences() {
        let text = "Erster Satz. Dr. Müller kommt am 3. März.\n\nZweiter Absatz! Noch einer?"
        let s = ApptorTTS.sentences(in: text)
        XCTAssertEqual(s.map(\.text), ["Erster Satz.", "Dr. Müller kommt am 3. März.", "Zweiter Absatz!", "Noch einer?"])
        XCTAssertEqual(s.map { String(text[$0.range]) }, s.map(\.text))
        XCTAssertEqual(s.map(\.pauseBefore), [0, 0.12, 0.35, 0.12])
    }

    /// ApptorModel.speak's split, rewritten for ICU (Normalize.swift modelSentences); expected values from Node.
    func testModelSentences() {
        XCTAssertEqual(modelSentences("Er kam am 12. mai. Dann ging er."), ["Er kam am 12. mai.", "Dann ging er."])
        XCTAssertEqual(modelSentences("Er war 12. Dann kam sie."), ["Er war 12.", "Dann kam sie."])
        XCTAssertEqual(modelSentences("Am 123. tag. Ja."), ["Am 123.", "tag.", "Ja."])
        XCTAssertEqual(modelSentences("Seite 1.2. weiter. Gut!"), ["Seite 1.2.", "weiter.", "Gut!"])
        XCTAssertEqual(modelSentences("Wir lasen Kapitel 3.  und dann 4. Fertig? ja."), ["Wir lasen Kapitel 3.  und dann 4.", "Fertig?", "ja."])
    }

    func testWordTable() throws {
        let dir = try voiceDirectory()
        let t = try WordTable(url: dir.appendingPathComponent("wiktionary-frequent-de.aptb"))
        XCTAssertEqual(t.phones("Hallo"), "h a l oːˈ")
        XCTAssertNil(t.phones("Hallox"))
        let known = try WordTable(url: dir.appendingPathComponent("known.aptb"))
        XCTAssertTrue(known.contains("kaffee"))
        XCTAssertFalse(known.contains("Kaffee"))
    }
}
