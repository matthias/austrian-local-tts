// Builds the widget from src/ into dist/, the folder a site serves:
//   tts-reader.js        the element (ES module; with player, tts-cache and core/src/sentences.ts in it)
//   tts-worker.js        its worker (ES module; with core/src/apptor.ts, text.ts, g2p.ts and tts-cache in it)
//   tts-reader-embed.js  the one-tag embed (classic script)
//   voice-chat.js        the <voice-chat> element (ES module; core/src/voice-chat, the microphone, the player; it starts
//                        tts-worker.js for its voice and ear-worker.js for Silero VAD and flash-turn)
//   data, models, vendor links into core/ (models and vendor: core/fetch.sh); the test pages, linked
// apptor-tts.js and ONNX Runtime Web stay files of their own: they are imported by URL at run time.
//
//   node apps/web/build.ts           once (npm run build)
//   node apps/web/build.ts --watch   again on every change (npm run watch)
import * as esbuild from "esbuild";
import { mkdir, rm, symlink } from "node:fs/promises";

const here = new URL("./", import.meta.url);
const dist = new URL("dist/", here);
const src = (file: string) => new URL("src/" + file, here).pathname;
const watch = process.argv.includes("--watch");

await rm(dist, {recursive: true, force: true});
await mkdir(dist);
for (const name of ["data", "models", "vendor"]) await symlink(`../../../core/${name}`, new URL(name, dist));
for (const page of ["widget-test.html", "embed-test.html", "voice-chat-test.html"]) await symlink(`../${page}`, new URL(page, dist));

const common: esbuild.BuildOptions = {bundle: true, target: "es2022", outdir: dist.pathname, logLevel: "info", charset: "utf8"};
const contexts = await Promise.all([
  esbuild.context({...common, entryPoints: [src("tts-reader.ts"), src("tts-worker.ts"), src("voice-chat.ts"), src("ear-worker.ts")], format: "esm"}),
  esbuild.context({...common, entryPoints: [src("tts-reader-embed.ts")], format: "iife"}),
]);
if (watch) await Promise.all(contexts.map((c) => c.watch()));
else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}
