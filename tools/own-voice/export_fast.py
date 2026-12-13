"""apptor-tiny-tts-at's weights in tiny-voca-de's faster ONNX graph: core/models/apptor/apptor-tiny-tts-at.fast.onnx.

apptor's graph and tiny-voca-de's export are two ONNX renderings of the same architecture. tiny-voca-de's
(src/tiny_voca/export.py, by marselnenaj, Apache-2.0) is arranged for ONNX Runtime: no padding or masks, every linear
layer one product, the Fourier transforms as matrix products. This script loads apptor's weights into tiny-voca-de's
PyTorch model (apptor_weights.py), adds apptor's accent input to that export and writes the graph the apps load. The
weights are apptor's, unchanged; the seven inputs and two outputs are those of apptor's graph, so
apptor-tiny-tts-at.json describes it as well.

    curl -sfLO https://huggingface.co/apptor/apptor-tiny-tts-at/resolve/e28eb444250b4d06162e6ba8e5090c4284345913/apptor-tiny-tts-at.onnx
    python tools/own-voice/export_fast.py --tiny-voca ../tiny-voca-de --onnx apptor-tiny-tts-at.onnx \
        --output core/models/apptor/apptor-tiny-tts-at.fast.onnx --check

Run it with the Python of a tiny-voca-de checkout (its .venv: torch, onnx, onnxruntime, numpy; tested with
tiny-voca-de v0.1.2, 11d8367). apptor-tiny-tts-at.json must lie next to --onnx (core/fetch.sh puts it into
core/models/apptor/). The checkout is only imported, never changed.

--check runs both graphs on token strings of 9 to 60 tokens, both voices, accents 0, 1 and 1.6, three speeds and two
pitch settings: every duration must be the same, and the audio, whose noise is drawn at random inside each graph, as
close to apptor's as two runs of apptor's graph are to each other.

--mark keeps tiny-voca-de's machine-readable AI-generated mark in the audio (its watermark.py). Off by default, as
apptor's graph has none.
"""
import argparse
import importlib
import json
import sys
import types
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import apptor_weights as aw


def export(args):
    import torch
    graph, meta = aw.load_graph(args.onnx)
    build = types.SimpleNamespace(work=str(args.work), onnx=str(args.onnx), tiny_voca=str(args.tiny_voca))
    model, _, _ = aw.build_model(build, meta, aw.onnx_state(graph))
    ex = importlib.import_module("tiny_voca.export")
    at = meta["voices"].index(meta.get("accent_style", "AT"))

    class Row(torch.nn.Module):
        def __init__(self, value):
            super().__init__()
            self.value = value

        def forward(self, _voice):
            return self.value

    class WithAccent(ex.Exportable):
        """apptor's accent: the encoder's voice row moves toward the AT row, the frame stack's row (the timbre) stays."""

        def forward(self, tokens, stress, voice, speed, pitch_shift, pitch_range, accent):
            own = self.model.voices
            row = own(voice)
            # Exportable.forward asks m.voices(voice) once, for the encoder
            self.model._modules["voices"] = Row(row + accent * (own.weight[at][None] - row))
            try:
                return super().forward(tokens, stress, voice, speed, pitch_shift, pitch_range)
            finally:
                self.model._modules["voices"] = own

    wrapper = WithAccent(model).eval()
    if not args.mark:
        wrapper.mark_real.zero_()
        wrapper.mark_imaginary.zero_()
    names = [*ex.INPUTS, "accent"]
    if names != meta["inputs"]:
        raise ValueError(f"inputs {names} differ from apptor's {meta['inputs']}")
    axes = {"tokens": {1: "tokens"}, "stress": {1: "tokens"}, "audio": {1: "samples"}, "durations": {1: "tokens"}}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with torch.no_grad():
        torch.onnx.export(wrapper, (*ex.example_inputs(), torch.tensor([1.0])), str(args.output), input_names=names,
                          output_names=list(ex.OUTPUTS), dynamic_axes=axes, opset_version=17, do_constant_folding=True, dynamo=False)
    print(json.dumps({"output": str(args.output), "bytes": args.output.stat().st_size, "inputs": names, "mark": args.mark}))


def check(args):
    import onnxruntime as ort
    _, meta = aw.load_graph(args.onnx)
    old, new = (ort.InferenceSession(str(p), providers=["CPUExecutionProvider"]) for p in (args.onnx, args.output))
    one = lambda v: np.array([v], np.float32)
    rng = np.random.default_rng(1)
    phones = np.arange(17, len(meta["symbols"]))      # after the specials and punctuation
    sp, bos, eos, stop = (meta["symbols"].index(s) for s in ("<sp>", "<bos>", "<eos>", "."))
    rows, same, total = [], 0, 0
    for length in (9, 24, 60):
        tokens = rng.choice(phones, length)
        tokens[5::6] = sp                              # word gaps
        tokens[[0, -2, -1]] = bos, stop, eos
        stress = np.zeros(length, np.int64)
        stress[2::6] = 1
        for voice in (0, 1):
            for accent, speed, shift, spread in ((0.0, 1.0, 0.0, 1.0), (1.0, 1.15, 0.0, 1.0), (1.6, 0.8, 0.0, 1.0), (1.0, 1.5, 0.116, 1.4)):
                feed = {"tokens": tokens[None].astype(np.int64), "stress": stress[None], "voice": np.array([voice], np.int64),
                        "speed": one(speed), "pitch_shift": one(shift), "pitch_range": one(spread), "accent": one(accent)}
                a1, d1 = old.run(None, feed)
                a2, _ = old.run(None, feed)
                a3, d3 = new.run(None, feed)
                total += 1
                same += int(np.array_equal(d1, d3))
                if a1.shape == a3.shape and a1.shape[-1] >= 2048:
                    rows.append((aw.log_mel_distance(a1[0], a2[0]), aw.log_mel_distance(a1[0], a3[0])))
    spread, distance = (float(np.mean(c)) for c in zip(*rows))
    ok = same == total and len(rows) == total and distance <= 1.2 * spread + 0.3
    print(json.dumps({"durations_equal": f"{same} of {total}", "apptor_vs_apptor_db": round(spread, 2),
                      "apptor_vs_fast_db": round(distance, 2)}))
    print("OK: the fast graph speaks like apptor's" if ok else "MISMATCH")
    return 0 if ok else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--tiny-voca", required=True, type=Path, help="a tiny-voca-de checkout (only imported)")
    parser.add_argument("--onnx", required=True, type=Path, help="apptor's apptor-tiny-tts-at.onnx, with its .json beside it")
    parser.add_argument("--output", required=True, type=Path, help="the new .onnx")
    parser.add_argument("--work", default="work/apptor", type=Path, help="scratch folder (the phone inventory)")
    parser.add_argument("--mark", action="store_true", help="keep tiny-voca-de's AI-generated mark in the audio")
    parser.add_argument("--check", action="store_true", help="compare the new graph with apptor's after the export")
    args = parser.parse_args()
    export(args)
    sys.exit(check(args) if args.check else 0)


if __name__ == "__main__":
    main()
