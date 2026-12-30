import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { pool } from './db.js';

const UPLOAD_DIR = join(process.cwd(), 'uploads');
const MIME_MAP: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
};

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Env ${name} belum diisi di .env`);
  }
  return val;
}

async function main() {
  const accountId = requireEnv('R2_ACCOUNT_ID');
  const accessKeyId = requireEnv('R2_ACCESS_KEY_ID');
  const secretAccessKey = requireEnv('R2_SECRET_ACCESS_KEY');
  const bucket = requireEnv('R2_BUCKET_NAME');
  const publicBaseUrl = requireEnv('R2_PUBLIC_URL').replace(/\/$/, '');

  const s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });

  const allFiles = await readdir(UPLOAD_DIR);
  const audioFiles = allFiles.filter((name) => {
    const ext = extname(name).toLowerCase();
    return Boolean(MIME_MAP[ext]);
  });

  if (audioFiles.length === 0) {
    console.log('Tidak ada file audio di folder uploads/.');
    await pool.end();
    return;
  }

  console.log(`Mengunggah ${audioFiles.length} file audio ke Cloudflare R2 bucket "${bucket}"...`);

  let uploaded = 0;
  let dbUpdated = 0;

  for (const filename of audioFiles) {
    const ext = extname(filename).toLowerCase();
    const contentType = MIME_MAP[ext] || 'application/octet-stream';
    const filePath = join(UPLOAD_DIR, filename);
    const body = await readFile(filePath);

    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: filename,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
    uploaded += 1;

    const newUrl = `${publicBaseUrl}/${filename}`;
    const res = await pool.query(
      `UPDATE entries
       SET audio_url = $1
       WHERE audio_url LIKE $2
       RETURNING id`,
      [newUrl, `%/${filename}`]
    );
    dbUpdated += res.rowCount ?? 0;
    console.log(`  [OK] ${filename} -> ${newUrl} (db rows updated: ${res.rowCount ?? 0})`);
  }

  console.log(`\nSelesai! ${uploaded} file terunggah ke R2, ${dbUpdated} baris entries diperbarui di Neon DB.`);
  await pool.end();
}

main().catch((err) => {
  console.error('Gagal upload ke Cloudflare R2:', err instanceof Error ? err.message : err);
  process.exit(1);
});
