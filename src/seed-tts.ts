import 'dotenv/config';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pool } from './db.js';

const UPLOAD_DIR = join(process.cwd(), 'uploads');
const TTS_SCRIPT = join(process.cwd(), 'tts', 'generate_tts.py');
const PYTHON_BIN =
  process.env.TTS_PYTHON ||
  (existsSync(join(process.cwd(), '.venv-tts', 'Scripts', 'python.exe'))
    ? join(process.cwd(), '.venv-tts', 'Scripts', 'python.exe')
    : 'python');
const API_ORIGIN = (process.env.PUBLIC_API_URL || `http://localhost:${process.env.PORT || 8000}`).replace(/\/$/, '');

async function runBatchPython(jobsPath: string): Promise<{ results: Array<{ id: number; ok: boolean; out?: string; model?: string; error?: string }> }> {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, [TTS_SCRIPT, '--batch', '--input', jobsPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      const text = String(chunk);
      stderr += text;
      process.stderr.write(text);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `generate_tts.py keluar dengan kode ${code}`));
        return;
      }
      try {
        const lastLine = stdout.trim().split('\n').pop() || '{}';
        resolve(JSON.parse(lastLine));
      } catch (err) {
        reject(new Error(`Output JSON tidak valid: ${String(err)} | ${stdout.slice(0, 200)}`));
      }
    });
  });
}

async function main() {
  await mkdir(UPLOAD_DIR, { recursive: true });

  const entriesRes = await pool.query(
    `SELECT e.id, e.text_daerah, l.code AS language_code
     FROM entries e
     JOIN languages l ON l.id = e.language_id
     WHERE e.status = 'validated'
       AND e.type <> 'cerita'
       AND (e.audio_url IS NULL OR e.audio_url = '')
     ORDER BY l.code ASC, e.id ASC`
  );

  if (entriesRes.rows.length === 0) {
    console.log('Semua entri terverifikasi sudah memiliki audio.');
    await pool.end();
    return;
  }

  console.log(`Menyiapkan batch Meta MMS-TTS untuk ${entriesRes.rows.length} entri...`);

  const jobs = entriesRes.rows.map((row) => {
    const hash = createHash('sha1').update(`${row.language_code}:${row.text_daerah.trim().toLowerCase()}`).digest('hex').slice(0, 16);
    const filename = `tts-${row.id}-${hash}.wav`;
    return {
      id: row.id as number,
      text: String(row.text_daerah),
      lang: String(row.language_code),
      filename,
      out: join(UPLOAD_DIR, filename),
    };
  });

  const jobsFile = join(UPLOAD_DIR, '.tts-jobs.json');
  await writeFile(jobsFile, JSON.stringify(jobs, null, 2), 'utf-8');

  const { results } = await runBatchPython(jobsFile);
  let successCount = 0;

  for (const res of results) {
    if (!res.ok) {
      console.warn(`  [SKIP] entry #${res.id}: ${res.error}`);
      continue;
    }
    const job = jobs.find((j) => j.id === res.id);
    if (!job) continue;

    const audioUrl = `${API_ORIGIN}/audio/${job.filename}`;
    await pool.query(
      `INSERT INTO audio_files (entry_id, speaker_role, mime_type, storage_path)
       VALUES ($1, 'tts', 'audio/wav', $2)`,
      [job.id, job.out]
    );
    await pool.query(
      `UPDATE entries SET audio_url = $1 WHERE id = $2 AND (audio_url IS NULL OR audio_url = '')`,
      [audioUrl, job.id]
    );
    successCount += 1;
    console.log(`  [OK] entry #${job.id} (${job.lang}) -> ${res.model}`);
  }

  console.log(`Selesai! ${successCount}/${jobs.length} entri berhasil dibuatkan audio Meta MMS-TTS.`);
  await pool.end();
}

main().catch((err) => {
  console.error('Gagal menjalankan seed-tts:', err instanceof Error ? err.message : err);
  console.error('Pastikan sudah menginstal dependensi di nusabahasa-api/tts/README.md');
  process.exit(1);
});
