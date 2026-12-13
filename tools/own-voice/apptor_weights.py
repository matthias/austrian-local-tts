"""apptor-tiny-tts-at's ONNX weights as a tiny-voca(-de) PyTorch model, and back.

apptor publishes only the ONNX graph. Its 185 initializers are the complete weight set of a tiny-voca model
(4,536,139 parameters): named ones keep their PyTorch names, the linear layers sit transposed in ``onnx::MatMul_*``
initializers whose consuming node names the module (``/encoder/blocks.0/attention/qkv/MatMul``). The accent input
is the encoder's voice row moved toward the ``AT`` row: ``voices[v] + accent * (voices[AT] - voices[v])``; the
frame stack's voice row (``frame_voices``) is the timbre and ignores the accent.

    # the model as a PyTorch checkpoint tiny-voca-de can load, plus the phone inventory it needs
    python tools/own-voice/apptor_weights.py extract --tiny-voca ../tiny-voca-de-upstream \
        --onnx core/models/apptor/apptor-tiny-tts-at.onnx --output work/apptor

    # does the PyTorch model speak like the ONNX graph? (durations exact, spectra within the noise spread)
    python tools/own-voice/apptor_weights.py check --tiny-voca ../tiny-voca-de-upstream \
        --onnx core/models/apptor/apptor-tiny-tts-at.onnx

    # trained weights back into apptor's own graph, with any added voice rows (same inputs, same accent wiring)
    python tools/own-voice/apptor_weights.py insert --tiny-voca ../tiny-voca-de-upstream \
        --onnx core/models/apptor/apptor-tiny-tts-at.onnx --checkpoint runs/me/inference.pt --output out/apptor-me.onnx

Run it with the Python of a tiny-voca-de checkout (its ``.venv``: torch, onnx, onnxruntime, numpy). The checkout is
only imported, never changed.
"""

import argparse
import importlib
import json
import os
import sys
import types
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper

HERE = Path(__file__).resolve().parent
# Nodes whose module path in the graph differs from the state dict.
RENAMED = {"harmonic": "vocoder.harmonic", "noise": "vocoder.noise"}
# Everything in the training configuration of tiny-voca-de that is not a voice or the inventory size; apptor's
# graph agrees with it (checked by ``extract``: every tensor shape must match).
BASE_CONFIG = HERE / "tiny-voca-config.json"


def load_graph(path):
    model = onnx.load(str(path))
    meta = json.loads(Path(path).with_suffix(".json").read_text(encoding="utf-8"))
    return model, meta


def initializer_names(model):
    """``state dict name -> (initializer name, transposed)``."""
    names = {}
    inits = {t.name for t in model.graph.initializer}
    for t in model.graph.initializer:
        if t.name.startswith("model."):
            names[t.name] = (t.name, False)
    for node in model.graph.node:
        if node.op_type != "MatMul":
            continue
        for name in node.input:
            if name in inits and name.startswith("onnx::MatMul"):
                path = node.name.strip("/").rsplit("/", 1)[0].replace("/", ".")
                path = RENAMED.get(path, path)
                names[f"model.{path}.weight"] = (name, True)
    return names


def accent_constant(model):
    """The name of the ``AT`` style row the graph keeps as a constant (input of ``/Sub``)."""
    for node in model.graph.node:
        if node.name == "/Sub":
            return node.input[0]
    raise ValueError("no /Sub node: not an apptor accent graph")


def onnx_state(model):
    arrays = {t.name: numpy_helper.to_array(t) for t in model.graph.initializer}
    return {key.removeprefix("model."): (arrays[name].T if transposed else arrays[name]).copy()
            for key, (name, transposed) in initializer_names(model).items()}


def inventory(meta, model):
    """Consonants and vowels in apptor's token order, from the graph's own phone and vowel tables."""
    symbols = meta["symbols"]
    tables = {}
    consts = {n.output[0]: numpy_helper.to_array(n.attribute[0].t) for n in model.graph.node if n.op_type == "Constant"}
    for node in model.graph.node:
        if node.op_type == "Gather" and node.input[0] in consts and consts[node.input[0]].shape == (len(symbols),):
            tables[node.name] = [symbols[i] for i in np.nonzero(consts[node.input[0]])[0]]
    phones = [s for s in max(tables.values(), key=len) if not s.startswith("<")]
    vowels = min(tables.values(), key=len)
    consonants = [p for p in phones if p not in vowels]
    if symbols[17:] != consonants + vowels:
        raise ValueError("unexpected symbol order")
    voiceless = [p for p in consonants if p in ("p", "t", "k", "f", "s", "ʃ", "ç", "x", "h", "ts", "pf", "tʃ")]
    return {"note": "apptor-tiny-tts-at phone inventory, read from its ONNX graph", "consonants": consonants,
            "vowels": vowels, "voiceless": voiceless, "fallback": {}}


def import_tiny_voca(checkout, inventory_file):
    """Import tiny-voca-de from ``checkout/src`` with apptor's inventory in place of eSpeak's."""
    os.environ["TINY_VOCA_FRONTEND"] = "de"
    package = types.ModuleType("tiny_voca")
    package.__path__ = [str(Path(checkout) / "src" / "tiny_voca")]
    sys.modules["tiny_voca"] = package   # skips the package __init__, which would read the eSpeak inventory first
    text_de = importlib.import_module("tiny_voca.text_de")
    text_de.INVENTORY_FILE = Path(inventory_file)
    config = importlib.import_module("tiny_voca.config")
    model = importlib.import_module("tiny_voca.model")
    text = importlib.import_module("tiny_voca.text")
    return config.Config, model.TinyVoca, text


def build_model(args, meta, state, voices=None):
    import torch
    out = Path(args.work)
    out.mkdir(parents=True, exist_ok=True)
    inv = out / "inventory.json"
    graph, _ = load_graph(args.onnx)
    inv.write_text(json.dumps(inventory(meta, graph), ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    Config, TinyVoca, text = import_tiny_voca(args.tiny_voca, inv)
    if list(text.SYMBOLS) != meta["symbols"]:
        raise ValueError("tiny-voca symbol table differs from apptor's")
    base = json.loads(BASE_CONFIG.read_text())
    config = Config.from_dict({**base, "speakers": voices or meta["voices"], "vocab_size": len(meta["symbols"])})
    model = TinyVoca(config)
    own = model.state_dict()
    missing, extra = sorted(set(own) - set(state)), sorted(set(state) - set(own))
    if missing or extra:
        raise ValueError(f"state dict differs: missing {missing}, extra {extra}")
    for key, value in state.items():
        if tuple(own[key].shape) != value.shape:
            raise ValueError(f"{key}: {tuple(own[key].shape)} in tiny-voca, {value.shape} in the graph")
    model.load_state_dict({k: torch.from_numpy(v) for k, v in state.items()}, strict=True)
    return model.eval(), config, text


def extract(args):
    import torch
    graph, meta = load_graph(args.onnx)
    state = onnx_state(graph)
    model, config, _ = build_model(args, meta, state)
    out = Path(args.work)
    # The format of tiny-voca-de's inference.pt (train.export_model), without its front-end fingerprint: the phones
    # come from this repository's front end, not from eSpeak.
    torch.save({"format_version": 4, "config": config.to_dict(), "step": meta.get("step"), "frontend": {"apptor": True},
                "annotation": None, "model": model.state_dict(), "accent_style": meta.get("accent_style")}, out / "apptor-inference.pt")
    print(json.dumps({"parameters": sum(v.size for v in state.values()), "tensors": len(state), "voices": meta["voices"],
                      "output": str(out / "apptor-inference.pt")}))


def check(args):
    """The PyTorch model against the graph on a few token strings: durations must match exactly; the audio, whose
    noise excitation is drawn at random inside the graph, must be as close to the graph's as two graph runs are to
    each other."""
    import onnxruntime as ort
    import torch
    graph, meta = load_graph(args.onnx)
    model, config, text = build_model(args, meta, onnx_state(graph))
    session = ort.InferenceSession(str(args.onnx), providers=["CPUExecutionProvider"])
    ids = {s: i for i, s in enumerate(meta["symbols"])}
    # "Grüß Gott, wie geht es dir?" and "Servus." in apptor phones (core/src/apptor.ts writes the same ids).
    examples = [["<bos>", "ɡ", "r", "yː", "s", "<sp>", "ɡ", "ɔ", "t", ",", "<sp>", "v", "iː", "<sp>", "ɡ", "eː", "t", "<sp>",
                 "ɛ", "s", "<sp>", "d", "iː", "ɐ", "?", "<eos>"],
                ["<bos>", "z", "ɛ", "r", "v", "ʊ", "s", ".", "<eos>"]]
    stresses = [[0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
                [0, 0, 1, 0, 0, 0, 0, 0, 0]]
    report = []
    at = meta["voices"].index(meta.get("accent_style", "AT"))
    voices = model.voices.weight.data.clone()
    for tokens, stress in zip(examples, stresses):
        tok = np.array([[ids[t] for t in tokens]], dtype=np.int64)
        st = np.array([stress], dtype=np.int64)
        for voice in (0, 1):
            for accent in (0.0, 1.0):
                feed = {"tokens": tok, "stress": st, "voice": np.array([voice], dtype=np.int64),
                        "speed": np.array([1.0], np.float32), "pitch_shift": np.array([0.0], np.float32),
                        "pitch_range": np.array([1.0], np.float32), "accent": np.array([accent], np.float32)}
                a1, d1 = session.run(None, feed)
                a2, _ = session.run(None, feed)
                # accent in PyTorch: the encoder's voice row moved toward the AT row, the frame row unchanged
                model.voices.weight.data[voice] = voices[voice] + accent * (voices[at] - voices[voice])
                with torch.no_grad():
                    wave, _, extra = model.synthesize(torch.from_numpy(tok), torch.from_numpy(st), torch.tensor([tok.shape[1]]),
                                                      torch.tensor([voice]), voiced_vowels=True, seed=1)
                model.voices.weight.data.copy_(voices)
                d_torch = extra["durations"][0].numpy()
                a3 = wave[0].numpy()
                n = min(len(a1[0]), len(a2[0]), len(a3))
                spread = log_mel_distance(a1[0][:n], a2[0][:n])
                distance = log_mel_distance(a1[0][:n], a3[:n])
                report.append({"tokens": len(tokens), "voice": meta["voices"][voice], "accent": accent,
                               "durations_equal": bool(np.array_equal(d1[0], d_torch)),
                               "graph_vs_graph_db": round(spread, 2), "graph_vs_torch_db": round(distance, 2)})
    for row in report:
        print(json.dumps(row))
    ok = all(r["durations_equal"] and r["graph_vs_torch_db"] <= 1.5 * r["graph_vs_graph_db"] + 0.5 for r in report)
    print("OK: the PyTorch model speaks like the graph" if ok else "MISMATCH")
    return 0 if ok else 1


def log_mel_distance(a, b, n_fft=1024, hop=256):
    """Mean absolute difference of log magnitude spectra in dB (crude, enough to tell same model from another)."""
    def spec(x):
        frames = np.lib.stride_tricks.sliding_window_view(x, n_fft)[::hop] * np.hanning(n_fft)
        return 20 * np.log10(np.abs(np.fft.rfft(frames, axis=1)) + 1e-5)
    return float(np.mean(np.abs(spec(a) - spec(b))))


def insert(args):
    """Write a checkpoint's weights into a copy of apptor's graph. Voice tables may have grown (new voices appended
    after AT); the AT row and the accent constant must be unchanged, so the accent keeps its meaning."""
    import torch
    graph, meta = load_graph(args.onnx)
    state = torch.load(args.checkpoint, map_location="cpu", weights_only=True)
    weights = {f"model.{k}": v.numpy() for k, v in state["model"].items()}
    voices = list(state["config"]["speakers"])
    if voices[:len(meta["voices"])] != meta["voices"]:
        raise ValueError(f"the checkpoint's voices {voices} must start with the graph's {meta['voices']}")
    names = initializer_names(graph)
    by_init = {t.name: t for t in graph.graph.initializer}
    for key, (name, transposed) in names.items():
        value = weights[key].T if transposed else weights[key]
        old = by_init[name]
        if key not in ("model.voices.weight", "model.frame_voices.weight") and tuple(old.dims) != value.shape:
            raise ValueError(f"{key}: shape {value.shape}, graph {tuple(old.dims)}")
        old.CopyFrom(numpy_helper.from_array(np.ascontiguousarray(value.astype(np.float32)), name))
    at = meta["voices"].index(meta.get("accent_style", "AT"))
    constant = by_init[accent_constant(graph)]
    style = numpy_helper.to_array(constant)
    if not np.allclose(style[0], weights["model.voices.weight"][at], atol=1e-6):
        print("note: the AT row changed in training; the accent constant follows it", file=sys.stderr)
        constant.CopyFrom(numpy_helper.from_array(weights["model.voices.weight"][at:at + 1].astype(np.float32), constant.name))
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(graph, str(out))
    out.with_suffix(".json").write_text(json.dumps({**meta, "voices": voices, "step": state.get("step")}, ensure_ascii=False,
                                                   indent=1) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(out), "voices": voices}))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("extract", "check", "insert"))
    parser.add_argument("--tiny-voca", required=True, type=Path, help="a tiny-voca-de checkout (only imported)")
    parser.add_argument("--onnx", required=True, type=Path, help="apptor-tiny-tts-at.onnx, with its .json beside it")
    parser.add_argument("--work", "--output-dir", dest="work", default="work/apptor", type=Path)
    parser.add_argument("--output", type=Path, help="insert: the new .onnx (its .json is written beside it)")
    parser.add_argument("--checkpoint", type=Path, help="insert: a tiny-voca inference.pt with apptor's inventory")
    args = parser.parse_args()
    if args.command == "extract" and args.output:
        args.work = args.output
    sys.exit({"extract": extract, "check": check, "insert": insert}[args.command](args) or 0)


if __name__ == "__main__":
    main()
