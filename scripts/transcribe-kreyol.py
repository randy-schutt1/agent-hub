"""Transcribe a long Haitian Creole recording (a sermon) with the Kreyòl Whisper model.

Usage: <creole-stt venv python> transcribe-kreyol.py <audio file> <out.json>

Runs with infrastructure/creole-stt's virtualenv (torch + transformers, model cached by that project).
Writes {"model", "device", "seconds", "segments": [{"start", "end", "text"}]} once the whole file
is done, through a temp file and a rename, so a half-written transcript never appears.
"""
import json
import os
import sys
import time

MODEL = os.environ.get("AGENT_HUB_STT_MODEL", "jsbeaudry/whisper-medium-oswald")


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: transcribe-kreyol.py <audio> <out.json>", file=sys.stderr)
        return 2
    audio, out = sys.argv[1], sys.argv[2]
    import torch
    from transformers import pipeline

    if torch.backends.mps.is_available():
        device, dtype = "mps", torch.float32  # fp16 is unreliable for Whisper attention on MPS
    else:
        device, dtype = "cpu", torch.float32
    t0 = time.time()
    pipe = pipeline("automatic-speech-recognition", model=MODEL, device=device, torch_dtype=dtype)
    # 30 s windows with timestamps: long audio is cut into chunks, and each segment keeps its time
    # one 30 s window at a time: batches of 4 reached 24 GB on MPS for a 37-minute sermon (2026-12-11)
    res = pipe(audio, chunk_length_s=30, batch_size=1, return_timestamps=True,
               generate_kwargs={"task": "transcribe"})
    segments = []
    for c in res.get("chunks") or []:
        start, end = (c.get("timestamp") or (None, None))
        text = (c.get("text") or "").strip()
        if text:
            segments.append({"start": start, "end": end, "text": text})
    if not segments and (res.get("text") or "").strip():
        segments.append({"start": 0, "end": None, "text": res["text"].strip()})
    data = {"model": MODEL, "device": device, "seconds": round(time.time() - t0, 1), "segments": segments}
    tmp = out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, out)
    print(f"{len(segments)} segments in {data['seconds']} s on {device}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
