"""Transcribe a long Haitian Creole recording (a sermon) with the Kreyòl Whisper model.

Usage: <creole-stt venv python> transcribe-kreyol.py <audio file> <out.json>

Runs with infrastructure/creole-stt's virtualenv (torch + transformers, model cached by that project).

The recording is decoded once (ffmpeg, 16 kHz mono) and transcribed in blocks of about BLOCK_S seconds,
each cut at the quietest moment near its boundary so a word isn't split. After every block the work so
far is saved to <out>.partial.json (temp file + rename). A rerun on the same audio resumes after the last
saved block, so a stopped run loses at most one block. When every block is done, <out> is written the
same way ({"model", "device", "seconds", "segments": [{"start", "end", "text"}]}) and the partial file is
removed, so a half-written transcript never appears as <out>.

Test hook: AGENT_HUB_STT_FAKE=1 replaces the model with a stub that returns one segment per block
(AGENT_HUB_STT_FAKE_SLEEP seconds each), so the saving and resuming can be tested without torch.
"""
import json
import os
import subprocess
import sys
import time

MODEL = os.environ.get("AGENT_HUB_STT_MODEL", "jsbeaudry/whisper-medium-oswald")
RATE = 16000
BLOCK_S = float(os.environ.get("AGENT_HUB_STT_BLOCK_S", "120"))
SEARCH_S = 3.0  # look this far either side of a block boundary for the quietest moment
FRAME = RATE // 50  # 20 ms frames for the loudness search


def decode(audio: str):
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", audio, "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def cut_points(samples):
    """Block boundaries in samples: every BLOCK_S, moved to the quietest 20 ms within SEARCH_S of it."""
    import numpy as np
    n, step, reach = len(samples), int(BLOCK_S * RATE), int(SEARCH_S * RATE)
    cuts, at = [0], step
    while at < n - reach:
        lo, hi = at - reach, at + reach
        frames = samples[lo:hi][: (hi - lo) // FRAME * FRAME].reshape(-1, FRAME)
        quiet = int(np.argmin((frames ** 2).mean(axis=1)))
        cuts.append(lo + quiet * FRAME + FRAME // 2)
        at = cuts[-1] + step
    cuts.append(n)
    return cuts


def save(path: str, data: dict):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)


def load_pipe():
    if os.environ.get("AGENT_HUB_STT_FAKE") == "1":
        pause = float(os.environ.get("AGENT_HUB_STT_FAKE_SLEEP", "0"))

        def fake(inp, **_):
            time.sleep(pause)
            secs = len(inp["raw"]) / RATE
            return {"chunks": [{"timestamp": (0.0, round(secs, 2)), "text": f"block of {secs:.0f} s"}]}
        return fake, "fake"
    import torch
    from transformers import pipeline
    device = "mps" if torch.backends.mps.is_available() else "cpu"  # fp32: fp16 is unreliable for Whisper attention on MPS
    return pipeline("automatic-speech-recognition", model=MODEL, device=device, torch_dtype=torch.float32), device


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: transcribe-kreyol.py <audio> <out.json>", file=sys.stderr)
        return 2
    audio, out = sys.argv[1], sys.argv[2]
    partial = out + ".partial.json"
    t0 = time.time()
    samples = decode(audio)
    cuts = cut_points(samples)
    total = len(cuts) - 1
    state = {"model": MODEL, "block_s": BLOCK_S, "samples": len(samples), "cuts": cuts, "done": 0, "seconds": 0.0, "segments": []}
    try:
        with open(partial, encoding="utf-8") as f:
            prev = json.load(f)
        # resume only the same work: same model, same audio length, same blocks
        if all(prev.get(k) == state[k] for k in ("model", "block_s", "samples", "cuts")):
            state = prev
            print(f"[scout] resuming after block {state['done']} of {total} ({cuts[state['done']] / RATE / 60:.1f} min done)", flush=True)
    except (OSError, ValueError):
        pass
    pipe, device = load_pipe()
    for i in range(state["done"], total):
        a, b = cuts[i], cuts[i + 1]
        offset = a / RATE
        # 30 s windows with timestamps inside the block; one window at a time (batches of 4 reached 24 GB on MPS, 2026-12-11)
        res = pipe({"raw": samples[a:b].copy(), "sampling_rate": RATE}, chunk_length_s=30, batch_size=1, return_timestamps=True,
                   generate_kwargs={"task": "transcribe"}) if device != "fake" else pipe({"raw": samples[a:b]})
        found = []
        for c in res.get("chunks") or []:
            start, end = c.get("timestamp") or (None, None)
            text = (c.get("text") or "").strip()
            if text:
                found.append({"start": round(offset + (start or 0), 2), "end": round(offset + end, 2) if end is not None else round(b / RATE, 2), "text": text})
        if not found and (res.get("text") or "").strip():
            found.append({"start": round(offset, 2), "end": round(b / RATE, 2), "text": res["text"].strip()})
        state["segments"] += found
        state["done"] = i + 1
        state["seconds"] = round(state["seconds"] + (time.time() - t0), 1)
        t0 = time.time()
        save(partial, state)
        print(f"[scout] block {i + 1}/{total} saved ({b / RATE / 60:.1f} of {len(samples) / RATE / 60:.1f} min) {time.strftime('%H:%M:%S')}", flush=True)
    save(out, {"model": MODEL, "device": device, "seconds": state["seconds"], "segments": state["segments"]})
    os.remove(partial)
    print(f"{len(state['segments'])} segments in {state['seconds']} s on {device}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
