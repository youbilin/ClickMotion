"""Optional isolated worker: UTF-8 JSON line, then mono 16 kHz float32 PCM."""
import contextlib
import json
import os
from pathlib import Path
import sys


def align(request, raw):
    import numpy as np

    samples = np.frombuffer(raw, dtype="<f4").copy()
    model = Path(request["model"]).resolve(strict=True)
    if request["engine"] == "paraformer":
        import sherpa_onnx

        recognizer = sherpa_onnx.OfflineRecognizer.from_paraformer(
            paraformer=str(model),
            tokens=str(model.with_name("tokens.txt")),
            num_threads=2,
            provider="cpu",
        )
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, samples)
        recognizer.decode_stream(stream)
        result = stream.result
        return {
            "tokens": list(result.tokens),
            "timestamps": list(result.timestamps),
            "durations": list(getattr(result, "durations", [])),
        }

    if request["engine"] != "whisperx" or not model.is_dir():
        raise ValueError("Expected a local WhisperX CTC model directory")
    os.environ["HF_HUB_OFFLINE"] = "1"
    import whisperx

    aligner, metadata = whisperx.load_align_model(
        language_code=request["language"], device="cpu", model_name=str(model),
        model_cache_only=True,
    )
    transcript = [{"text": request["text"], "start": 0.0, "end": len(samples) / 16000}]
    result = whisperx.align(transcript, aligner, metadata, samples, "cpu")
    return {"word_segments": result["word_segments"]}


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):
        header = json.loads(sys.stdin.buffer.readline().decode("utf-8"))
        response = align(header, sys.stdin.buffer.read())
    print(json.dumps(response, ensure_ascii=True, allow_nan=False))
