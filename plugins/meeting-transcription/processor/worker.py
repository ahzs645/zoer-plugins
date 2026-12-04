#!/usr/bin/env python3
"""Societyer protocol v1 worker. Convex owns the queue; this directory holds no job database."""
from __future__ import annotations
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

CHUNK = 5 * 1024 * 1024
MAX_FILE = 500 * 1024 * 1024
MAX_SEGMENTS = 200_000
PAGE_BYTES = 192_000
MODELS = {"tiny", "base", "small", "medium", "large-v3", "large-v3-turbo"}
STOP = False

class Revoked(Exception):
    pass

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def private_config(path):
    path = Path(path)
    if not path.is_file() or stat.S_IMODE(path.stat().st_mode) & 0o077:
        raise ValueError("Worker config must be a private file (chmod 600).")
    config = json.loads(path.read_text())
    url = urllib.parse.urlsplit(config.get("brokerUrl", ""))
    if url.scheme != "https" or not re.fullmatch(r"[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev", url.hostname or "") or url.path != "/meeting-transcription" or url.query or url.fragment or url.username or url.password or url.port:
        raise ValueError("Use Societyer's HTTPS workers.dev transcription endpoint.")
    if not re.fullmatch(r"[a-f0-9]{64}", config.get("pairingKey", "")):
        raise ValueError("Invalid pairing credential.")
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,100}", config.get("workerId", "zoer-whisperx")):
        raise ValueError("Invalid worker identity.")
    return config


class Client:
    def __init__(self, config):
        self.config = config
        self.opener = urllib.request.build_opener(NoRedirect)

    def call(self, operation, data=None, binary=False):
        body = encode({"operation": operation, "data": data or {}})
        for attempt in range(5):
            request = urllib.request.Request(self.config["brokerUrl"], data=body, headers={"Authorization": "Bearer " + self.config["pairingKey"], "Content-Type": "application/json", "User-Agent": "Societyer-WhisperX/1.0"}, method="POST")
            try:
                with self.opener.open(request, timeout=65) as response:
                    limit = CHUNK if binary else 512_000
                    payload = response.read(limit + 1)
                    if len(payload) > limit:
                        raise ValueError("Oversized broker response.")
                    return payload if binary else json.loads(payload)
            except urllib.error.HTTPError as error:
                if error.code in (401, 403, 409):
                    raise Revoked("Connection, processing lease or requested operation is no longer valid.") from None
                if error.code < 500 and error.code != 429:
                    raise ValueError("Broker rejected the request.") from None
            except (urllib.error.URLError, TimeoutError):
                pass
            if STOP:
                raise Revoked("Worker stopping.")
            if attempt == 4:
                raise ConnectionError("Broker unavailable after retries.")
            time.sleep(min(2 ** attempt, 8))


def validate_settings(settings, capabilities):
    if settings.get("model") not in MODELS or settings.get("device") not in ("cpu", "cuda"):
        raise ValueError("Unsupported model or device.")
    if capabilities.get("models") and settings["model"] not in capabilities["models"]:
        raise ValueError("This worker supports tiny, base and small models on CPU. Use a GPU worker for larger models.")
    if settings["device"] == "cuda" and not capabilities.get("cuda"):
        raise ValueError("This worker has no CUDA GPU.")
    if settings.get("diarize") and not capabilities.get("diarization"):
        raise ValueError("Speaker identification needs a configured Hugging Face token and accepted model terms.")
    batch = settings.get("batchSize")
    if type(batch) is not int or not 1 <= batch <= 32 or not re.fullmatch(r"auto|[a-z]{2,3}", settings.get("language", "")):
        raise ValueError("Invalid language or batch size.")
    for name in ("minSpeakers", "maxSpeakers"):
        if name in settings and (type(settings[name]) is not int or not 1 <= settings[name] <= 32):
            raise ValueError("Invalid speaker count.")
    if settings.get("minSpeakers", 1) > settings.get("maxSpeakers", 32):
        raise ValueError("Invalid speaker range.")


def capabilities():
    import importlib.metadata
    # Probe hardware without loading the ML stack in the supervisor.
    gpu = subprocess.run(["sh", "-c", "command -v nvidia-smi >/dev/null && nvidia-smi -L >/dev/null 2>&1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    return {"engine": "whisperx", "version": importlib.metadata.version("whisperx"), "cuda": gpu, "diarization": bool(os.environ.get("HF_TOKEN")), "models": sorted(MODELS) if gpu else ["tiny", "base", "small"], "maxFileBytes": MAX_FILE, "maxDurationSeconds": 86400, "diarizationMaxDurationSeconds": 3600}


def result_pages(segments):
    page = []
    for segment in segments:
        if len(encode([segment])) > PAGE_BYTES:
            raise ValueError("A single transcript segment exceeds the page limit.")
        if page and (len(page) >= 50 or len(encode(page + [segment])) > PAGE_BYTES):
            yield page
            page = []
        page.append(segment)
    if page:
        yield page


def normalized_segments(raw, offset=0.0, owned_start=0.0, owned_end=86400.0):
    """Keep aligned words in their window once, including across decode boundaries."""
    for segment in raw:
        start = float(segment.get("start", 0)) + offset
        end = float(segment.get("end", start - offset)) + offset
        text = str(segment.get("text", "")).strip()
        if not text or not math.isfinite(start) or not math.isfinite(end) or end < start:
            continue
        words = []
        raw_words = segment.get("words", [])
        last_word_start = start
        for index, word in enumerate(raw_words):
            value = str(word.get("word", "")).strip()
            if not value:
                continue
            # Unalignable punctuation/numerals retain their text, with a bounded inferred timestamp.
            ws = float(word.get("start", start - offset + (end - start) * index / max(1, len(raw_words)))) + offset
            we = float(word.get("end", ws - offset)) + offset
            if not math.isfinite(ws) or not math.isfinite(we):
                raise ValueError("Non-finite word timing.")
            ws = max(last_word_start, min(end, ws)); we = max(ws, min(end, we))
            last_word_start = ws
            if owned_start <= ws < owned_end:
                words.append({"text": value, "startSec": round(ws, 3), "endSec": round(we, 3)})
        if raw_words and not words:
            continue
        if not raw_words and not owned_start <= start < owned_end:
            continue
        label = str(segment.get("speaker", "Speaker"))
        if not re.fullmatch(r"[A-Za-z0-9 _.-]{1,80}", label):
            label = "Speaker"
        if words:
            for index in range(0, len(words), 500):
                part = words[index:index + 500]
                yield {"speaker": label, "text": " ".join(w["text"] for w in part), "startSec": part[0]["startSec"], "endSec": max(w["endSec"] for w in part), "words": part}
        else:
            yield {"speaker": label, "text": text, "startSec": round(start, 3), "endSec": round(end, 3)}


def engine(input_path, output_path, settings_path):
    """Runs in a disposable child; cancellation terminates model inference and ffmpeg."""
    import gc
    import torch
    import whisperx
    def progress(phase, fraction):
        target = Path(output_path + ".progress")
        temporary = target.with_suffix(".tmp")
        temporary.write_bytes(encode({"phase": phase, "progress": round(min(0.85, max(0.2, fraction)), 4)}))
        temporary.replace(target)
    progress("Loading WhisperX model", 0.2)
    torch.set_num_threads(2)
    settings = json.loads(Path(settings_path).read_text())
    duration = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", input_path], timeout=30).decode().strip())
    if not math.isfinite(duration) or not 0 < duration <= 86400:
        raise ValueError("Recordings must be at most 24 hours long.")
    if settings["diarize"] and duration > 3600:
        raise ValueError("This worker limits automatic speaker identification to one hour; use manual speakers for longer recordings.")
    device = settings["device"]
    language = None if settings["language"] == "auto" else settings["language"]
    model = whisperx.load_model(settings["model"], device, compute_type="int8" if device == "cpu" else "float16", language=language, vad_method="silero", threads=2)
    align_models = {}
    diarization = None
    if settings["diarize"]:
        from whisperx.diarize import DiarizationPipeline
        progress("Identifying speakers", 0.22)
        diarizer = DiarizationPipeline(token=os.environ["HF_TOKEN"], device=device)
        diarization = diarizer(input_path, min_speakers=settings.get("minSpeakers"), max_speakers=settings.get("maxSpeakers"))
        del diarizer
    count = 0
    detected = language
    with open(output_path, "w", encoding="utf8") as output:
        for owned_start in range(0, math.ceil(duration), 600):
            start = max(0, owned_start - 2)
            length = min(duration - start, 600 + owned_start - start + 2)
            chunk_path = str(Path(output_path).with_suffix(".wav"))
            subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-ss", str(start), "-i", input_path, "-t", str(length), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-y", chunk_path], check=True, timeout=180)
            audio = whisperx.load_audio(chunk_path)
            progress("Transcribing recording", 0.25 + 0.55 * owned_start / duration)
            result = model.transcribe(audio, batch_size=settings["batchSize"], language=detected, progress_callback=lambda percent: progress("Transcribing recording", 0.25 + 0.55 * min(duration, owned_start + min(600, duration - owned_start) * percent / 100) / duration))
            detected = detected or result["language"]
            if result["segments"]:
                progress("Aligning word timings", 0.25 + 0.55 * min(duration, owned_start + 600) / duration)
                if detected not in align_models:
                    align_models[detected] = whisperx.load_align_model(language_code=detected, device=device)
                align_model, metadata = align_models[detected]
                aligned = whisperx.align(result["segments"], align_model, metadata, audio, device, return_char_alignments=False)
                rows = list(normalized_segments(aligned["segments"], start, owned_start, min(duration + 0.001, owned_start + 600)))
                if diarization is not None:
                    # Assign against global recording times so speaker IDs stay consistent across windows.
                    candidate = {"segments": [{"start": r["startSec"], "end": r["endSec"], "text": r["text"], "words": [{"start": w["startSec"], "end": w["endSec"], "word": w["text"]} for w in r.get("words", [])]} for r in rows]}
                    tagged = whisperx.assign_word_speakers(diarization, candidate)
                    rows = list(normalized_segments(tagged["segments"]))
                for row in rows:
                    count += 1
                    if count > MAX_SEGMENTS:
                        raise ValueError("Transcript has too many segments.")
                    output.write(encode(row).decode() + "\n")
                output.flush()
            del audio, result
            Path(chunk_path).unlink(missing_ok=True)
            gc.collect()
    if not count:
        raise ValueError("No speech was detected in this recording.")
    Path(output_path + ".meta").write_text(json.dumps({"durationSeconds": math.ceil(duration * 1000) / 1000, "language": detected, "segmentCount": count}))


def process_job(client, job, caps, scratch):
    settings = job["settings"]
    validate_settings(settings, caps)
    if not isinstance(job["size"], int) or not 0 < job["size"] <= MAX_FILE or len(job["hashes"]) != math.ceil(job["size"] / CHUNK):
        raise ValueError("Invalid recording manifest.")
    lease = {"jobId": job["id"], "lease": job["lease"]}
    with tempfile.TemporaryDirectory(prefix="societyer-job-", dir=scratch) as directory:
        root = Path(directory)
        media = root / "recording.media"
        with media.open("wb") as output:
            for offset in range(0, job["size"], CHUNK):
                if STOP:
                    raise Revoked("Worker stopping.")
                client.call("heartbeat", {**lease, "phase": "Downloading verified recording", "progress": 0.2 * offset / job["size"]})
                payload = client.call("download", {**lease, "offset": offset}, binary=True)
                if len(payload) != min(CHUNK, job["size"] - offset) or hashlib.sha256(payload).hexdigest() != job["hashes"][offset // CHUNK]:
                    raise ValueError("Recording checksum mismatch.")
                output.write(payload)
        output_path = root / "result.jsonl"
        settings_path = root / "settings.json"
        settings_path.write_bytes(encode(settings))
        with (root / "engine.log").open("wb") as log:
            child = subprocess.Popen([sys.executable, __file__, "--engine", str(media), str(output_path), str(settings_path)], stdout=log, stderr=log, start_new_session=True)
            try:
                deadline = time.monotonic() + 48 * 3600
                while child.poll() is None:
                    if STOP or time.monotonic() > deadline:
                        raise Revoked("Worker stopping or processing deadline exceeded.")
                    status = {"phase": "WhisperX transcription and word alignment", "progress": 0.25}
                    progress_file = Path(str(output_path) + ".progress")
                    try:
                        if progress_file.stat().st_size <= 4096:
                            status = json.loads(progress_file.read_text())
                    except (OSError, ValueError):
                        pass
                    client.call("heartbeat", {**lease, **status})
                    for _ in range(20):
                        if STOP or child.poll() is not None:
                            break
                        time.sleep(1)
                if child.returncode:
                    # Keep one private diagnostic outside the temporary job directory.
                    # Never forward it to Convex, the UI, or journald: a library may log source text.
                    log.flush()
                    with (root / "engine.log").open("rb") as source_log:
                        source_log.seek(max(0, (root / "engine.log").stat().st_size - 32768))
                        diagnostic = source_log.read(32768)
                    diagnostic_path = Path(scratch).parent / "last-engine-error.log"
                    diagnostic_path.write_bytes(diagnostic)
                    diagnostic_path.chmod(0o600)
                    # Keep content/model output private. Operator diagnostics show phase and exit code only.
                    raise ValueError("WhisperX exited unsuccessfully; check model installation, device, language and speaker token.")
            finally:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGTERM)
                    try:
                        child.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait()
        meta = json.loads(Path(str(output_path) + ".meta").read_text())
        page_count = 0
        with output_path.open() as result:
            for page in result_pages(json.loads(line) for line in result):
                if STOP:
                    raise Revoked("Worker stopping.")
                client.call("heartbeat", {**lease, "phase": "Saving aligned transcript", "progress": 0.9})
                client.call("page", {**lease, "page": page_count, "segments": page})
                page_count += 1
        client.call("complete", {**lease, **meta, "pageCount": page_count})


def main():
    global STOP
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--config")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--engine", nargs=3)
    args = parser.parse_args()
    if args.engine:
        engine(*args.engine)
        return
    if args.check:
        caps = capabilities()
        for command in ("ffmpeg", "ffprobe"):
            subprocess.run([command, "-version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        print(json.dumps(caps))
        return
    config = private_config(args.config)
    caps = capabilities()
    scratch = Path(config.get("scratchDir", str(Path(args.config).resolve().parent / "scratch")))
    scratch.mkdir(mode=0o700, parents=True, exist_ok=True)
    if stat.S_IMODE(scratch.stat().st_mode) & 0o077:
        raise ValueError("Scratch directory must be private (chmod 700).")
    client = Client(config)
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: globals().__setitem__("STOP", True))
    while not STOP:
        job = None
        try:
            response = client.call("claim", {"workerId": config.get("workerId", "zoer-whisperx"), "capabilities": caps})
            job = response.get("job")
            if job:
                print("Processing queued recording.", flush=True)
                process_job(client, job, caps, scratch)
                print("Transcript ready for review in Societyer.", flush=True)
        except Revoked:
            print("Processing lease ended or connection revoked; discarded local recording and partial result.", flush=True)
        except Exception as error:
            print("Transcription worker request failed: " + type(error).__name__ + ". Check runtime and connection settings.", flush=True)
            if job:
                try:
                    client.call("fail", {"jobId": job["id"], "lease": job["lease"]})
                except Exception:
                    pass
        if args.once:
            break
        for _ in range(15):
            if STOP:
                break
            time.sleep(1)

if __name__ == "__main__":
    main()
