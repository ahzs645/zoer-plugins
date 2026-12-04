import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("worker", Path(__file__).with_name("worker.py"))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class WorkerTests(unittest.TestCase):
    def test_private_config(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "connection.json"
            path.write_text(json.dumps({"brokerUrl": "https://test.example.workers.dev/meeting-transcription", "pairingKey": "a" * 64}))
            path.chmod(0o600)
            self.assertEqual(worker.private_config(path)["pairingKey"], "a" * 64)
            path.chmod(0o644)
            with self.assertRaises(ValueError):
                worker.private_config(path)
            path.chmod(0o600)
            path.write_text(json.dumps({"brokerUrl": "http://127.0.0.1/meeting-transcription", "pairingKey": "a" * 64}))
            with self.assertRaises(ValueError):
                worker.private_config(path)

    def test_alignment_and_windows(self):
        raw = [{"start": 0, "end": 4, "text": "one two three", "speaker": "SPEAKER_00", "words": [{"word": "one", "start": 0, "end": 1}, {"word": "two", "start": 2, "end": 3}, {"word": "three"}]}]
        rows = list(worker.normalized_segments(raw, 598, 600, 1200))
        self.assertEqual(rows[0]["startSec"], 600)
        self.assertEqual([w["text"] for w in rows[0]["words"]], ["two", "three"])
        self.assertEqual(rows[0]["speaker"], "SPEAKER_00")
        self.assertEqual(list(worker.normalized_segments(raw, 0, 10, 20)), [])

    def test_inferred_words_keep_monotonic_timings(self):
        raw = [{"start": 0, "end": 10, "text": "one two three", "words": [{"word": "one", "start": 1, "end": 2}, {"word": "two"}, {"word": "three", "start": 2, "end": 3}]}]
        words = list(worker.normalized_segments(raw))[0]["words"]
        self.assertEqual([w["text"] for w in words], ["one", "two", "three"])
        starts = [w["startSec"] for w in words]
        self.assertEqual(starts, sorted(starts))

    def test_page_limits(self):
        rows = [{"speaker": "Speaker", "text": "word " * 300, "startSec": i, "endSec": i + 1} for i in range(1200)]
        pages = list(worker.result_pages(rows))
        self.assertEqual(sum(len(p) for p in pages), 1200)
        self.assertTrue(all(len(p) <= 50 and len(worker.encode(p)) <= worker.PAGE_BYTES for p in pages))
        large = {"speaker": "Speaker", "text": "🌿" * 20000, "startSec": 0, "endSec": 1}
        self.assertEqual(len(list(worker.result_pages([large] * 10))), 5)
        with self.assertRaises(ValueError):
            list(worker.result_pages([{**large, "text": "x" * 200000}]))

    def test_device_and_diarization_requirements(self):
        settings = {"model": "small", "language": "en", "device": "cpu", "batchSize": 4, "diarize": False}
        worker.validate_settings(settings, {})
        for bad in [{**settings, "device": "cuda"}, {**settings, "diarize": True}, {**settings, "batchSize": 0}, {**settings, "model": "untrusted/model"}, {**settings, "minSpeakers": 4, "maxSpeakers": 2}]:
            with self.assertRaises(ValueError):
                worker.validate_settings(bad, {})

if __name__ == "__main__":
    unittest.main()
