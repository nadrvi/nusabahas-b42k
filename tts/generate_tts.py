"""
NusaBahasa Regional TTS Engine (Open-Source — Meta MMS-TTS)

Menghasilkan pelafalan bahasa daerah Nusantara (Jawa, Sunda, Bali, Minang,
Bugis, Batak Toba, Makassar, Sasak, Madura) menggunakan model open-source
Meta Massively Multilingual Speech (MMS-TTS) dari Hugging Face.

Mode penggunaan:
  1. Single synthesis:
     python generate_tts.py --text "Sugeng enjang" --lang jv --out output.wav

  2. Batch synthesis (memuat model 1x per bahasa, jauh lebih cepat):
     python generate_tts.py --batch --input jobs.json
     Format jobs.json:
       [{"id": 1, "text": "Sugeng enjang", "lang": "jv", "out": "uploads/tts-1.wav"}]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import wave
from pathlib import Path
from typing import Dict, List, Tuple

# Pemetaan kode bahasa NusaBahasa -> kode ISO 639-3 model facebook/mms-tts-*
LANG_MODEL_MAP: Dict[str, str] = {
    "jv": "facebook/mms-tts-jav",  # Bahasa Jawa
    "su": "facebook/mms-tts-sun",  # Bahasa Sunda
    "ban": "facebook/mms-tts-ban",  # Bahasa Bali
    "min": "facebook/mms-tts-min",  # Bahasa Minangkabau
    "bug": "facebook/mms-tts-bug",  # Bahasa Bugis
    "btk": "facebook/mms-tts-bbc",  # Bahasa Batak Toba
    "mak": "facebook/mms-tts-mak",  # Bahasa Makassar
    "sas": "facebook/mms-tts-sas",  # Bahasa Sasak
    "mad": "facebook/mms-tts-mad",  # Bahasa Madura
    "id": "facebook/mms-tts-ind",  # Fallback Bahasa Indonesia
}

FALLBACK_MODEL = "facebook/mms-tts-ind"


def _load_deps():
    try:
        import numpy as np
        import torch
        from transformers import AutoTokenizer, VitsModel
    except ImportError as exc:
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": (
                        f"Dependency Python belum lengkap ({exc.name}). "
                        "Jalankan: pip install -r nusabahasa-api/tts/requirements.txt"
                    ),
                }
            ),
            file=sys.stderr,
        )
        sys.exit(2)
    return np, torch, AutoTokenizer, VitsModel


def _write_wav(path: str, waveform, sample_rate: int, np) -> None:
    out_path = Path(path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    audio = np.asarray(waveform, dtype=np.float32).squeeze()
    if audio.ndim == 0:
        audio = np.zeros(1, dtype=np.float32)
    peak = float(np.max(np.abs(audio)))
    if peak > 0:
        audio = audio / max(peak, 1.0) * 0.92
    pcm16 = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(out_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(pcm16.tobytes())


def _load_model(lang: str, AutoTokenizer, VitsModel, cache: Dict[str, Tuple[object, object, str]]):
    model_id = LANG_MODEL_MAP.get(lang.lower(), FALLBACK_MODEL)
    if model_id in cache:
        return cache[model_id]

    try:
        tokenizer = AutoTokenizer.from_pretrained(model_id)
        model = VitsModel.from_pretrained(model_id)
        model.eval()
        used_id = model_id
    except Exception:
        # Jika model bahasa spesifik gagal diunduh/tidak tersedia, fallback ke Indonesian MMS
        if FALLBACK_MODEL in cache:
            return cache[FALLBACK_MODEL]
        tokenizer = AutoTokenizer.from_pretrained(FALLBACK_MODEL)
        model = VitsModel.from_pretrained(FALLBACK_MODEL)
        model.eval()
        used_id = FALLBACK_MODEL

    cache[used_id] = (tokenizer, model, used_id)
    return cache[used_id]


def synthesize_one(text: str, lang: str, out: str, deps, cache) -> Dict[str, object]:
    np, torch, AutoTokenizer, VitsModel = deps
    tokenizer, model, used_id = _load_model(lang, AutoTokenizer, VitsModel, cache)
    inputs = tokenizer(text, return_tensors="pt")
    with torch.no_grad():
        output = model(**inputs).waveform
    sample_rate = getattr(model.config, "sampling_rate", 16000)
    _write_wav(out, output.cpu().numpy(), sample_rate, np)
    return {
        "ok": True,
        "lang": lang,
        "model": used_id,
        "out": os.path.abspath(out),
        "sample_rate": sample_rate,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="NusaBahasa Meta MMS-TTS Generator")
    parser.add_argument("--text", type=str, help="Teks bahasa daerah yang akan disintesis")
    parser.add_argument("--lang", type=str, default="jv", help="Kode bahasa (jv, su, ban, min, bug, btk, mak, sas, mad)")
    parser.add_argument("--out", type=str, help="Path file WAV keluaran")
    parser.add_argument("--batch", action="store_true", help="Mode batch dari JSON file atau stdin")
    parser.add_argument("--input", type=str, help="Path file JSON untuk mode batch")
    args = parser.parse_args()

    deps = _load_deps()
    cache: Dict[str, Tuple[object, object, str]] = {}

    if args.batch:
        raw = Path(args.input).read_text(encoding="utf-8") if args.input else sys.stdin.read()
        jobs: List[Dict[str, object]] = json.loads(raw)
        # Urutkan per bahasa agar setiap model dimuat hanya sekali
        jobs_sorted = sorted(jobs, key=lambda j: str(j.get("lang", "jv")))
        results = []
        for job in jobs_sorted:
            text = str(job.get("text", "")).strip()
            lang = str(job.get("lang", "jv")).strip()
            out = str(job.get("out", "")).strip()
            entry_id = job.get("id")
            if not text or not out:
                results.append({"id": entry_id, "ok": False, "error": "text atau out kosong"})
                continue
            try:
                res = synthesize_one(text, lang, out, deps, cache)
                res["id"] = entry_id
                results.append(res)
            except Exception as exc:
                results.append({"id": entry_id, "ok": False, "error": str(exc)})
        print(json.dumps({"ok": True, "results": results}, ensure_ascii=False))
        return

    if not args.text or not args.out:
        parser.error("Gunakan --text dan --out, atau gunakan --batch.")

    res = synthesize_one(args.text.strip(), args.lang.strip(), args.out.strip(), deps, cache)
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
