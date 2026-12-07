// Dictionaries for ApptorTTS: {word: "phones"} JSON (core/dictionaries/build_dictionary.py: Wiktionary, build_leo.py: Leo)
// -> sorted binary tables that the library reads memory-mapped, by binary search, without parsing at launch.
//
//     node apps/swift/scripts/build-tables.mjs core/models/wiktionary-de.json core/models/leo-at.json --out apps/swift/Demo/Voice
//
// Writes <name>.aptb for each dictionary (its words as written; core/src/apptor.ts loadApptor also files a lower-case word
// under its capitalised spelling unless the dictionary lists that spelling: the library does that at lookup) and
// known.aptb (every word of every dictionary in lower case, plus each dictionary's "_known" list: the words
// splitCompounds treats as known). Run in Node, so lower case follows JavaScript exactly as in the browser.
//
// A "_fallback" dictionary (core/dictionaries/build_english.py) gets flag 4 and adds nothing to known.aptb.
//
// Format (little endian): "APTB", u32 version (2), u32 flags (1: Austrian, 2: 16-bit phone ids, 4: fallback), u32 entries,
// u32 block size, u32 blocks, u32 phones; per phone: u8 length + UTF-8; u32 block offsets[blocks + 1] from the start
// of the entry area. Entries sorted by the UTF-8 bytes of the word, in blocks of `block size`, front-coded: u8 bytes
// shared with the previous word (0 for a block's first), the rest of the word, 0, phone ids (u8 or u16), end mark
// (0xFF or 0xFFFF). Joined by spaces the phones give the entry. A lookup binary-searches the blocks' first words, then
// reads one block.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = outAt >= 0 ? args[outAt + 1] : ".";
const inputs = args.filter((a, i) => i !== outAt && i !== outAt + 1);
mkdirSync(out, { recursive: true });

const BLOCK = 32;

function write(path, entries, flags) {
  const enc = new TextEncoder();
  const rows = entries.map(([w, phones]) => [Buffer.from(enc.encode(w)), phones ? phones.split(/\s+/).filter(Boolean) : []]);
  rows.sort((a, b) => Buffer.compare(a[0], b[0]));
  for (let i = 1; i < rows.length; i++) if (Buffer.compare(rows[i - 1][0], rows[i][0]) === 0) throw new Error("duplicate word");
  const phoneIds = new Map();
  for (const [, ph] of rows) for (const p of ph) if (!phoneIds.has(p)) phoneIds.set(p, phoneIds.size);
  const wide = phoneIds.size > 254;
  if (wide) flags |= 2;
  const chunks = [], blockOffsets = [];
  let size = 0;
  rows.forEach(([word, ph], i) => {
    let shared = 0;
    if (i % BLOCK === 0) blockOffsets.push(size);
    else { const prev = rows[i - 1][0]; while (shared < 255 && shared < prev.length && shared < word.length && prev[shared] === word[shared]) shared++; }
    const ids = ph.map((p) => phoneIds.get(p));
    const e = Buffer.alloc(1 + word.length - shared + 1 + (ids.length + 1) * (wide ? 2 : 1));
    let o = 0;
    e.writeUInt8(shared, o++); word.copy(e, o, shared); o += word.length - shared; e.writeUInt8(0, o++);
    for (const id of [...ids, wide ? 0xffff : 0xff]) { if (wide) { e.writeUInt16LE(id, o); o += 2; } else e.writeUInt8(id, o++); }
    chunks.push(e); size += e.length;
  });
  blockOffsets.push(size);
  const table = [...phoneIds.keys()].map((p) => Buffer.from(enc.encode(p)));
  const header = Buffer.alloc(28);
  header.write("APTB", 0, "latin1");
  [2, flags, rows.length, BLOCK, blockOffsets.length - 1, table.length].forEach((v, i) => header.writeUInt32LE(v, 4 + 4 * i));
  const phones = Buffer.concat(table.map((t) => Buffer.concat([Buffer.from([t.length]), t])));
  const offsets = Buffer.alloc(4 * blockOffsets.length);
  blockOffsets.forEach((v, i) => offsets.writeUInt32LE(v, 4 * i));
  const buf = Buffer.concat([header, phones, offsets, ...chunks]);
  writeFileSync(path, buf);
  console.log(`${path}: ${rows.length} words, ${table.length} phones, ${(buf.length / 1e6).toFixed(2)} MB`);
}

const known = new Set();
for (const file of inputs) {
  const d = JSON.parse(readFileSync(file, "utf8"));
  const into = {};
  for (const w of (d._known || "").split(" ")) if (w) known.add(w.toLowerCase());
  for (const [w, phones] of Object.entries(d)) if (!w.startsWith("_")) {   // core/src/apptor.ts loadApptor
    into[w] = phones; if (!d._fallback) known.add(w.toLowerCase());
  }
  write(join(out, basename(file).replace(/\.json$/, ".aptb")), Object.entries(into), (d._austrian ? 1 : 0) | (d._fallback ? 4 : 0));
}
write(join(out, "known.aptb"), [...known].map((w) => [w, ""]), 0);
