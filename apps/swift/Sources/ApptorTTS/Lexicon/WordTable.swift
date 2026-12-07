import Foundation

/// A dictionary table made by scripts/build-tables.mjs, read memory-mapped: opening it reads only the header, a lookup
/// binary-searches the blocks' first words and decodes one block of 32 entries.
public final class WordTable: @unchecked Sendable {
    public let url: URL
    public let count: Int
    public let isAustrian: Bool
    /// English fallback (scripts/build_english.py): asked last, in lower case.
    public let isFallback: Bool
    private let data: Data
    private let wide: Bool
    private let blockSize: Int
    private let blocks: Int
    private let phones: [String]
    private let offsetsAt: Int
    private let entriesAt: Int

    public init(url: URL) throws {
        self.url = url
        let data = try Data(contentsOf: url, options: .alwaysMapped)
        self.data = data
        func u32(_ at: Int) -> Int {
            data.withUnsafeBytes { Int(UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: at, as: UInt32.self))) }
        }
        guard data.count >= 28, data.prefix(4) == Data("APTB".utf8), u32(4) == 2 else {
            throw ApptorError.badResource("\(url.lastPathComponent) is not a word table (version 2)")
        }
        let flags = u32(8)
        isAustrian = flags & 1 != 0
        isFallback = flags & 4 != 0
        wide = flags & 2 != 0
        count = u32(12)
        blockSize = u32(16)
        blocks = u32(20)
        var at = 28
        var phones: [String] = []
        for _ in 0..<u32(24) {
            let n = Int(data[data.startIndex + at])
            phones.append(String(decoding: data[(data.startIndex + at + 1)..<(data.startIndex + at + 1 + n)], as: UTF8.self))
            at += 1 + n
        }
        self.phones = phones
        offsetsAt = at
        entriesAt = at + 4 * (blocks + 1)
    }

    public func contains(_ word: String) -> Bool { find(word) != nil }

    /// The phones of `word` ("k a f eːˈ"), or nil.
    public func phones(_ word: String) -> String? {
        guard let ids = find(word) else { return nil }
        return ids.map { phones[$0] }.joined(separator: " ")
    }

    private func find(_ word: String) -> [Int]? {
        let key = Array(word.utf8)
        if key.isEmpty || key.contains(0) || blocks == 0 { return nil }
        return data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> [Int]? in
            let base = raw.baseAddress!.assumingMemoryBound(to: UInt8.self)
            func offset(_ i: Int) -> Int {
                Int(UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: offsetsAt + 4 * i, as: UInt32.self)))
            }
            // the first word of block b: after its prefix byte (0), up to the 0
            func compareHead(_ b: Int) -> Int {
                var p = entriesAt + offset(b) + 1
                var i = 0
                while true {
                    let c = base[p]
                    if c == 0 { return i == key.count ? 0 : -1 }       // head is a prefix of key: head < key
                    if i == key.count { return 1 }
                    if c != key[i] { return c < key[i] ? -1 : 1 }
                    i += 1; p += 1
                }
            }
            // last block whose head <= key
            var lo = 0, hi = blocks - 1, block = -1
            while lo <= hi {
                let mid = (lo + hi) / 2
                let c = compareHead(mid)
                if c == 0 { block = mid; break }
                if c < 0 { block = mid; lo = mid + 1 } else { hi = mid - 1 }
            }
            if block < 0 { return nil }
            var p = entriesAt + offset(block)
            let end = entriesAt + offset(block + 1)
            var current: [UInt8] = []
            while p < end {
                let shared = Int(base[p]); p += 1
                current.removeSubrange(shared...)
                while base[p] != 0 { current.append(base[p]); p += 1 }
                p += 1
                var ids: [Int] = []
                if wide {
                    while true {
                        let v = Int(UInt16(littleEndian: raw.loadUnaligned(fromByteOffset: p, as: UInt16.self))); p += 2
                        if v == 0xFFFF { break }
                        ids.append(v)
                    }
                } else {
                    while base[p] != 0xFF { ids.append(Int(base[p])); p += 1 }
                    p += 1
                }
                if current == key { return ids }
                if current.lexicographicallyPrecedes(key) == false { return nil }
            }
            return nil
        }
    }
}

/// core/src/apptor.ts loadApptor's map for one dictionary: the word as written, else a lower-case entry under its
/// capitalised spelling.
struct DictionaryMap: Sendable {
    let table: WordTable

    func lookup(_ w: String) -> String? {
        if let p = table.phones(w), !p.isEmpty { return p }
        guard let first = w.utf16.first else { return nil }
        let lower = String(decoding: [first], as: UTF16.self).lowercased() + w.jsSlice(1)
        guard lower != w, lower == lower.lowercased(), lower.jsCapitalized == w else { return nil }
        if let p = table.phones(lower), !p.isEmpty { return p }
        return nil
    }
}
