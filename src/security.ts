import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';

interface RateBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateBucket>();

// Bersihkan bucket kedaluwarsa secara berkala agar memori tetap ringan
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets.entries()) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, 60_000).unref();

export function getClientIp(c: Context): string {
  const fwd = c.req.header('x-forwarded-for');
  if (fwd) {
    const first = fwd.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = c.req.header('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);
  return 'local';
}

export function rateLimit(options: {
  name: string;
  max: number;
  windowMs: number;
  message?: string;
}): MiddlewareHandler {
  return async (c, next) => {
    const ip = getClientIp(c);
    const key = `${options.name}:${ip}`;
    const now = Date.now();
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
    } else if (existing.count >= options.max) {
      const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      c.header('Retry-After', String(retryAfter));
      return c.json(
        {
          detail:
            options.message ??
            'Terlalu banyak permintaan. Silakan tunggu beberapa saat lalu coba lagi.',
        },
        429
      );
    } else {
      existing.count += 1;
    }

    await next();
  };
}

export function parseSafeInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw) return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/**
 * Validasi magic-bytes file audio agar header Content-Type yang dipalsukan
 * tidak dapat mengunggah file berbahaya (HTML/JS/EXE).
 */
export function verifyAudioMagicBytes(bytes: Uint8Array, ext: string): boolean {
  if (bytes.length < 12) return false;
  const startsWith = (sig: number[], offset = 0) =>
    sig.every((b, i) => bytes[offset + i] === b);

  switch (ext) {
    case 'webm':
      // EBML header: 1A 45 DF A3
      return startsWith([0x1a, 0x45, 0xdf, 0xa3]);
    case 'ogg':
      // "OggS"
      return startsWith([0x4f, 0x67, 0x67, 0x53]);
    case 'wav':
      // "RIFF" .... "WAVE"
      return startsWith([0x52, 0x49, 0x46, 0x46], 0) && startsWith([0x57, 0x41, 0x56, 0x45], 8);
    case 'm4a':
      // "ftyp" at offset 4
      return startsWith([0x66, 0x74, 0x79, 0x70], 4);
    case 'mp3':
      // ID3 tag ("ID3") atau MPEG frame sync (FF FB / FF F3 / FF F2 / FF E0+)
      return (
        startsWith([0x49, 0x44, 0x33]) ||
        (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
      );
    default:
      return false;
  }
}

const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  'password123!',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  'qwerty123!',
  'admin123',
  'admin123!',
  'nusabahasa',
  'nusabahasa123',
]);

export function validateStrongPassword(password: string): string | null {
  if (password.length < 8) return 'Password minimal 8 karakter.';
  if (password.length > 128) return 'Password maksimal 128 karakter.';
  if (!/[a-z]/.test(password)) return 'Password wajib memuat huruf kecil (a-z).';
  if (!/[A-Z]/.test(password)) return 'Password wajib memuat huruf besar (A-Z).';
  if (!/[0-9]/.test(password)) return 'Password wajib memuat angka (0-9).';
  if (!/[^A-Za-z0-9]/.test(password)) {
    return 'Password wajib memuat simbol khusus (mis. !@#$%^&*).';
  }
  if (COMMON_WEAK_PASSWORDS.has(password.toLowerCase())) {
    return 'Password terlalu umum. Gunakan kombinasi yang lebih unik.';
  }
  return null;
}

export function generateOtpCode(): string {
  return String(randomInt(100000, 1000000));
}

export function hashOtpCode(email: string, code: string): string {
  return createHash('sha256')
    .update(`${email.trim().toLowerCase()}:${code.trim()}`)
    .digest('hex');
}

export function safeCompareHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}
