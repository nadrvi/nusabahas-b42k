# NusaBahasa Regional TTS (Meta MMS-TTS — Open-Source)

Engine pelafalan bahasa daerah berbasis **Meta Massively Multilingual Speech (MMS-TTS)** yang gratis & open-source dari Hugging Face.

## Pemetaan Model Bahasa Daerah
| Kode | Bahasa | Model Hugging Face |
| :--- | :--- | :--- |
| `jv` | Bahasa Jawa | `facebook/mms-tts-jav` |
| `su` | Bahasa Sunda | `facebook/mms-tts-sun` |
| `ban` | Bahasa Bali | `facebook/mms-tts-ban` |
| `min` | Bahasa Minangkabau | `facebook/mms-tts-min` |
| `bug` | Bahasa Bugis | `facebook/mms-tts-bug` |
| `btk` | Bahasa Batak Toba | `facebook/mms-tts-bbc` |
| `mak` | Bahasa Makassar | `facebook/mms-tts-mak` |
| `sas` | Bahasa Sasak | `facebook/mms-tts-sas` |
| `mad` | Bahasa Madura | `facebook/mms-tts-mad` |

## Setup Sekali Jalan
```powershell
cd d:\coding\NusaBahasa\nusabahasa-api
python -m venv .venv-tts
.\.venv-tts\Scripts\activate
pip install -r tts/requirements.txt
```

## Pre-generate Audio Seluruh Entri Database
```powershell
cd d:\coding\NusaBahasa\nusabahasa-api
npx tsx src/seed-tts.ts
```

## Aktifkan TTS On-Demand di Backend
Tambahkan di `nusabahasa-api/.env`:
```env
ENABLE_MMS_TTS=true
TTS_PYTHON=d:/coding/NusaBahasa/nusabahasa-api/.venv-tts/Scripts/python.exe
```
