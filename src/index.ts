import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { pool } from "./db.js";
import {
  getPlatformMismatchMessage,
  isRoleAllowedOnPlatform,
  requireAuth,
  requireRole,
  resolveClientPlatform,
  signAccessToken,
  signRefreshToken,
  verifyToken,
  type AuthPayload,
  type ClientPlatform,
  type UserRole,
} from "./auth.js";
import {
  generateOtpCode,
  hashOtpCode,
  parseSafeInt,
  rateLimit,
  safeCompareHex,
  validateStrongPassword,
  verifyAudioMagicBytes,
} from "./security.js";
import { sendVerificationEmail } from "./email.js";

type Variables = { user: AuthPayload };
const app = new Hono<{ Variables: Variables }>();

const UPLOAD_DIR = join(process.cwd(), "uploads");
const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB untuk maks 90 detik
const ALLOWED_AUDIO_MIME: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
};
const EXT_TO_MIME: Record<string, string> = {
  webm: "audio/webm",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

const TTS_SCRIPT = join(process.cwd(), "tts", "generate_tts.py");
const TTS_PYTHON =
  process.env.TTS_PYTHON ||
  (existsSync(join(process.cwd(), ".venv-tts", "Scripts", "python.exe"))
    ? join(process.cwd(), ".venv-tts", "Scripts", "python.exe")
    : "python");

async function synthesizeWithMmsTts(
  text: string,
  lang: string,
  outPath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      TTS_PYTHON,
      [TTS_SCRIPT, "--text", text, "--lang", lang, "--out", outPath],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("TTS synthesis timeout"));
    }, 60_000);
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        console.error("[TTS error]", stderr.trim());
        reject(new Error("TTS synthesis failed"));
      } else {
        resolve();
      }
    });
  });
}

const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

const parsePositiveInt = (raw: string | undefined): number | null => {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
};

async function issueSession(
  user: {
    id: number;
    email: string;
    role: UserRole;
  },
  platform: ClientPlatform,
) {
  const payload = {
    sub: String(user.id),
    email: user.email,
    role: user.role,
    platform,
  };
  const accessToken = await signAccessToken(payload);
  const refreshToken = await signRefreshToken(payload);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)`,
    [user.id, hashToken(refreshToken), expiresAt],
  );

  return { access_token: accessToken, refresh_token: refreshToken };
}

const defaultDevOrigins = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
];
const envOrigins = (process.env.CORS_ORIGIN || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const allowedOrigins = Array.from(
  new Set([...defaultDevOrigins, ...envOrigins]),
);

app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Permissions-Policy", "camera=(), geolocation=()");
  c.header("Cross-Origin-Resource-Policy", "cross-origin");
  c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (process.env.NODE_ENV === "production") {
    c.header(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }
  if (c.req.path.startsWith("/auth/")) {
    c.header("Cache-Control", "no-store");
  }
});

app.onError((err, c) => {
  console.error("[API Error]", err.message);
  return c.json({ detail: "Terjadi kesalahan internal pada server." }, 500);
});

app.use(
  "*",
  cors({
    origin: allowedOrigins,
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "Accept", "X-Client-App"],
    exposeHeaders: ["X-Total-Count", "X-Audio-Source"],
    maxAge: 600,
  }),
);

// Rate limiter untuk endpoint sensitif & mahal
const authRateLimit = rateLimit({
  name: "auth",
  max: 12,
  windowMs: 15 * 60 * 1000,
  message: "Terlalu banyak percobaan autentikasi. Coba lagi dalam beberapa menit.",
});
const uploadRateLimit = rateLimit({
  name: "upload",
  max: 20,
  windowMs: 10 * 60 * 1000,
  message: "Batas unggah audio sementara tercapai. Silakan tunggu sebentar.",
});
const ttsRateLimit = rateLimit({
  name: "tts",
  max: 30,
  windowMs: 60 * 1000,
  message: "Terlalu banyak permintaan sintesis suara. Tunggu sebentar.",
});

app.get("/", (c) => c.json({ name: "NusaBahasa API", status: "ok" }));
app.get("/health", (c) => c.json({ status: "ok" }));

// --- AUTH ---
const OTP_EXPIRES_MINUTES = 15;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_SECONDS = 60;

const registerSchema = z.object({
  name: z.string().trim().min(2, "Nama minimal 2 karakter").max(100),
  email: z
    .string()
    .trim()
    .email("Format email tidak valid.")
    .max(254)
    .refine(
      (v) => /^[^@\s]+@[^@\s.]+\.[^@\s]{2,}$/.test(v),
      "Domain email tidak valid.",
    ),
  password: z.string().min(1).max(128),
});

app.post("/auth/register", authRateLimit, async (c) => {
  const requestedPlatform = resolveClientPlatform(c) ?? "mobile";
  if (requestedPlatform !== "mobile") {
    return c.json(
      { detail: "Registrasi akun baru hanya tersedia melalui Aplikasi Pengguna (Mobile)." },
      403,
    );
  }

  const parsed = registerSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) {
    return c.json(
      { detail: parsed.error.issues[0]?.message ?? "Data tidak valid" },
      422,
    );
  }

  const pwError = validateStrongPassword(parsed.data.password);
  if (pwError) {
    return c.json({ detail: pwError }, 422);
  }

  const email = parsed.data.email.toLowerCase();
  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const otpCode = generateOtpCode();
  const otpHash = hashOtpCode(email, otpCode);
  const expiresAt = new Date(Date.now() + OTP_EXPIRES_MINUTES * 60 * 1000);

  try {
    const existingRes = await pool.query(
      `SELECT id, email_verified, email_verification_sent_at FROM users WHERE email = $1`,
      [email],
    );
    const existing = existingRes.rows[0];

    if (existing?.email_verified) {
      return c.json(
        { detail: "Email sudah terdaftar. Silakan masuk atau gunakan email lain." },
        409,
      );
    }

    if (existing && !existing.email_verified) {
      // Perbarui data pendaftaran yang belum terverifikasi (hargai cooldown kirim ulang)
      const lastSentMs = existing.email_verification_sent_at
        ? new Date(existing.email_verification_sent_at).getTime()
        : 0;
      const waitSec = Math.ceil(
        (lastSentMs + OTP_RESEND_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000,
      );
      if (waitSec > 0) {
        return c.json(
          {
            detail: `Kode verifikasi sudah dikirim. Tunggu ${waitSec} detik sebelum mengirim ulang.`,
            requires_verification: true,
            email,
            retry_after_seconds: waitSec,
          },
          429,
        );
      }

      await pool.query(
        `UPDATE users
         SET name = $1,
             password_hash = $2,
             email_verification_code_hash = $3,
             email_verification_expires_at = $4,
             email_verification_attempts = 0,
             email_verification_sent_at = NOW()
         WHERE id = $5`,
        [parsed.data.name, passwordHash, otpHash, expiresAt, existing.id],
      );
    } else {
      await pool.query(
        `INSERT INTO users (
           name, email, password_hash, email_verified,
           email_verification_code_hash, email_verification_expires_at,
           email_verification_attempts, email_verification_sent_at
         )
         VALUES ($1, $2, $3, FALSE, $4, $5, 0, NOW())`,
        [parsed.data.name, email, passwordHash, otpHash, expiresAt],
      );
    }

    const sendResult = await sendVerificationEmail({
      to: email,
      name: parsed.data.name,
      code: otpCode,
      expiresMinutes: OTP_EXPIRES_MINUTES,
    });

    return c.json(
      {
        requires_verification: true,
        email,
        expires_in_minutes: OTP_EXPIRES_MINUTES,
        message:
          sendResult.provider === "resend"
            ? `Kode verifikasi 6 digit telah dikirim ke ${email}.`
            : `Mode dev: kode verifikasi dicetak di log server (RESEND_API_KEY belum diset).`,
        ...(process.env.NODE_ENV !== "production" &&
        sendResult.provider === "dev-log"
          ? { dev_preview_code: otpCode }
          : {}),
      },
      201,
    );
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "23505") {
      return c.json(
        {
          detail:
            "Email sudah terdaftar. Silakan masuk atau gunakan email lain.",
        },
        409,
      );
    }
    console.error("[Register error]", err);
    return c.json(
      {
        detail:
          err instanceof Error
            ? err.message
            : "Gagal membuat akun atau mengirim email verifikasi.",
      },
      500,
    );
  }
});

const verifyEmailSchema = z.object({
  email: z.string().trim().email("Format email tidak valid.").max(254),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Kode verifikasi harus 6 digit angka."),
});

app.post("/auth/verify-email", authRateLimit, async (c) => {
  const requestedPlatform = resolveClientPlatform(c) ?? "mobile";
  if (requestedPlatform !== "mobile") {
    return c.json(
      { detail: "Verifikasi email hanya tersedia melalui Aplikasi Pengguna (Mobile)." },
      403,
    );
  }

  const parsed = verifyEmailSchema.safeParse(
    await c.req.json().catch(() => ({})),
  );
  if (!parsed.success) {
    return c.json(
      { detail: parsed.error.issues[0]?.message ?? "Data tidak valid." },
      422,
    );
  }

  const email = parsed.data.email.toLowerCase();
  const res = await pool.query(
    `SELECT id, name, email, role, status, created_at,
            email_verified, email_verification_code_hash,
            email_verification_expires_at, email_verification_attempts
     FROM users WHERE email = $1`,
    [email],
  );
  const row = res.rows[0];
  if (!row) {
    return c.json({ detail: "Kode verifikasi tidak valid." }, 400);
  }
  if (row.email_verified) {
    return c.json(
      { detail: "Email sudah terverifikasi. Silakan langsung masuk." },
      409,
    );
  }
  if (
    !row.email_verification_code_hash ||
    !row.email_verification_expires_at ||
    new Date(row.email_verification_expires_at).getTime() < Date.now()
  ) {
    return c.json(
      { detail: "Kode verifikasi sudah kedaluwarsa. Silakan kirim ulang kode baru." },
      400,
    );
  }
  if ((row.email_verification_attempts ?? 0) >= OTP_MAX_ATTEMPTS) {
    return c.json(
      { detail: "Terlalu banyak percobaan salah. Silakan kirim ulang kode baru." },
      429,
    );
  }

  const expectedHash = String(row.email_verification_code_hash);
  const actualHash = hashOtpCode(email, parsed.data.code);
  if (!safeCompareHex(expectedHash, actualHash)) {
    await pool.query(
      `UPDATE users SET email_verification_attempts = email_verification_attempts + 1 WHERE id = $1`,
      [row.id],
    );
    const remaining = Math.max(
      0,
      OTP_MAX_ATTEMPTS - ((row.email_verification_attempts ?? 0) + 1),
    );
    return c.json(
      {
        detail:
          remaining > 0
            ? `Kode verifikasi salah. Sisa percobaan: ${remaining}.`
            : "Terlalu banyak percobaan salah. Silakan kirim ulang kode baru.",
      },
      400,
    );
  }

  const updated = await pool.query(
    `UPDATE users
     SET email_verified = TRUE,
         email_verification_code_hash = NULL,
         email_verification_expires_at = NULL,
         email_verification_attempts = 0
     WHERE id = $1
     RETURNING id, name, email, role, status, created_at`,
    [row.id],
  );
  const user = updated.rows[0];
  const tokens = await issueSession(user, "mobile");
  return c.json({ ok: true, user, ...tokens });
});

const resendVerificationSchema = z.object({
  email: z.string().trim().email("Format email tidak valid.").max(254),
});

app.post("/auth/resend-verification", authRateLimit, async (c) => {
  const parsed = resendVerificationSchema.safeParse(
    await c.req.json().catch(() => ({})),
  );
  if (!parsed.success) {
    return c.json(
      { detail: parsed.error.issues[0]?.message ?? "Email tidak valid." },
      422,
    );
  }

  const email = parsed.data.email.toLowerCase();
  const res = await pool.query(
    `SELECT id, name, email_verified, email_verification_sent_at
     FROM users WHERE email = $1`,
    [email],
  );
  const row = res.rows[0];

  // Respons generik agar tidak membocorkan daftar email terdaftar
  if (!row || row.email_verified) {
    return c.json({
      ok: true,
      message: "Jika email belum terverifikasi, kode baru telah dikirim.",
    });
  }

  const lastSentMs = row.email_verification_sent_at
    ? new Date(row.email_verification_sent_at).getTime()
    : 0;
  const waitSec = Math.ceil(
    (lastSentMs + OTP_RESEND_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000,
  );
  if (waitSec > 0) {
    return c.json(
      {
        detail: `Tunggu ${waitSec} detik sebelum meminta kode baru.`,
        retry_after_seconds: waitSec,
      },
      429,
    );
  }

  const otpCode = generateOtpCode();
  const otpHash = hashOtpCode(email, otpCode);
  const expiresAt = new Date(Date.now() + OTP_EXPIRES_MINUTES * 60 * 1000);

  await pool.query(
    `UPDATE users
     SET email_verification_code_hash = $1,
         email_verification_expires_at = $2,
         email_verification_attempts = 0,
         email_verification_sent_at = NOW()
     WHERE id = $3`,
    [otpHash, expiresAt, row.id],
  );

  const sendResult = await sendVerificationEmail({
    to: email,
    name: row.name,
    code: otpCode,
    expiresMinutes: OTP_EXPIRES_MINUTES,
  });

  return c.json({
    ok: true,
    expires_in_minutes: OTP_EXPIRES_MINUTES,
    message:
      sendResult.provider === "resend"
        ? `Kode verifikasi baru telah dikirim ke ${email}.`
        : "Mode dev: kode verifikasi baru dicetak di log server.",
    ...(process.env.NODE_ENV !== "production" &&
    sendResult.provider === "dev-log"
      ? { dev_preview_code: otpCode }
      : {}),
  });
});

app.post("/auth/login", authRateLimit, async (c) => {
  const rawHeader = (c.req.header("X-Client-App") || "").trim();
  const headerPlatform = resolveClientPlatform(c);
  if (rawHeader && !headerPlatform) {
    return c.json({ detail: "Header X-Client-App tidak valid." }, 400);
  }
  const platform: ClientPlatform = headerPlatform ?? "mobile";

  const body = (await c.req.json().catch(() => ({}))) as {
    email?: string;
    password?: string;
  };
  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";

  const result = await pool.query(
    `SELECT id, name, email, role, status, email_verified, password_hash, created_at
     FROM users WHERE email = $1`,
    [email],
  );
  const row = result.rows[0];
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    return c.json({ detail: "Email atau password salah." }, 401);
  }
  if (row.status !== "active") {
    return c.json({ detail: "Akun tidak aktif." }, 403);
  }

  const role = row.role as UserRole;
  if (!isRoleAllowedOnPlatform(role, platform)) {
    return c.json({ detail: getPlatformMismatchMessage(role, platform) }, 403);
  }

  if (row.email_verified === false) {
    return c.json(
      {
        detail:
          "Email belum diverifikasi. Silakan masukkan kode 6 digit yang dikirim ke email Anda.",
        code: "EMAIL_NOT_VERIFIED",
        email: row.email,
      },
      403,
    );
  }

  const { password_hash: _ph, email_verified: _ev, ...user } = row;
  const tokens = await issueSession(user, platform);
  return c.json({ user, ...tokens });
});

app.get("/auth/me", requireAuth, async (c) => {
  const authUser = c.get("user");
  const result = await pool.query(
    `SELECT id, name, email, role, status, created_at FROM users WHERE id = $1`,
    [Number(authUser.sub)],
  );
  if (!result.rows[0]) return c.json({ detail: "User tidak ditemukan" }, 404);
  return c.json(result.rows[0]);
});

app.post("/auth/refresh", authRateLimit, async (c) => {
  const { refresh_token } = (await c.req.json().catch(() => ({}))) as {
    refresh_token?: string;
  };
  if (!refresh_token)
    return c.json({ detail: "Refresh token wajib dikirim" }, 400);

  const expectedPlatform = resolveClientPlatform(c) ?? undefined;
  try {
    const payload = await verifyToken(refresh_token, "refresh", expectedPlatform);
    const tokenHash = hashToken(refresh_token);
    const tokenRes = await pool.query(
      `SELECT id FROM refresh_tokens
       WHERE token_hash = $1 AND user_id = $2 AND revoked = FALSE AND expires_at > NOW()`,
      [tokenHash, Number(payload.sub)],
    );
    if (!tokenRes.rows[0]) {
      return c.json(
        { detail: "Refresh token sudah dicabut atau kedaluwarsa" },
        401,
      );
    }

    const userRes = await pool.query(
      `SELECT id, email, role, status FROM users WHERE id = $1`,
      [Number(payload.sub)],
    );
    const user = userRes.rows[0];
    if (!user || user.status !== "active") {
      return c.json({ detail: "Akun tidak aktif" }, 401);
    }

    const dbRole = user.role as UserRole;
    if (!isRoleAllowedOnPlatform(dbRole, payload.platform)) {
      await pool.query(
        `UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1`,
        [tokenRes.rows[0].id],
      );
      return c.json(
        { detail: getPlatformMismatchMessage(dbRole, payload.platform) },
        403,
      );
    }

    // Rotation: cabut refresh token lama lalu terbitkan pasangan token baru
    await pool.query(
      `UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1`,
      [tokenRes.rows[0].id],
    );
    const tokens = await issueSession(user, payload.platform);
    return c.json(tokens);
  } catch {
    return c.json({ detail: "Refresh token tidak valid atau tidak sesuai platform." }, 401);
  }
});

app.post("/auth/logout", async (c) => {
  const { refresh_token } = (await c.req.json().catch(() => ({}))) as {
    refresh_token?: string;
  };
  if (refresh_token) {
    await pool.query(
      `UPDATE refresh_tokens SET revoked = TRUE WHERE token_hash = $1`,
      [hashToken(refresh_token)],
    );
  }
  return c.json({ ok: true });
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1, "Password saat ini wajib diisi"),
  new_password: z.string().min(1).max(128),
});

app.post("/auth/change-password", authRateLimit, requireAuth, async (c) => {
  const authUser = c.get("user");
  const parsed = changePasswordSchema.safeParse(
    await c.req.json().catch(() => ({})),
  );
  if (!parsed.success) {
    return c.json(
      { detail: parsed.error.issues[0]?.message ?? "Data tidak valid" },
      422,
    );
  }

  const pwError = validateStrongPassword(parsed.data.new_password);
  if (pwError) {
    return c.json({ detail: pwError }, 422);
  }

  if (parsed.data.current_password === parsed.data.new_password) {
    return c.json(
      { detail: "Password baru tidak boleh sama dengan password lama." },
      422,
    );
  }

  const userRes = await pool.query(
    `SELECT id, email, role, password_hash FROM users WHERE id = $1`,
    [Number(authUser.sub)],
  );
  const row = userRes.rows[0];
  if (!row) return c.json({ detail: "User tidak ditemukan" }, 404);

  const valid = await bcrypt.compare(
    parsed.data.current_password,
    row.password_hash,
  );
  if (!valid) {
    return c.json({ detail: "Password saat ini salah." }, 401);
  }

  const nextHash = await bcrypt.hash(parsed.data.new_password, 12);
  await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
    nextHash,
    row.id,
  ]);
  // Cabut seluruh refresh token lama agar perangkat lain wajib login ulang
  await pool.query(
    `UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1`,
    [row.id],
  );
  const tokens = await issueSession(row, authUser.platform);
  return c.json({ ok: true, ...tokens });
});

// --- LANGUAGES & ENTRIES ---
app.get("/languages", async (c) => {
  const result = await pool.query(
    `SELECT id, code, name, dialect, active FROM languages WHERE active = TRUE ORDER BY id ASC`,
  );
  return c.json(result.rows);
});

app.get("/entries", async (c) => {
  const mine = c.req.query("mine") === "true";
  const languageId = parsePositiveInt(c.req.query("language_id"));
  const statusQuery = c.req.query("status");
  const type = c.req.query("type");
  const hasAudio = c.req.query("has_audio") === "true";
  const q = c.req.query("q")?.trim().slice(0, 100);
  const page = parseSafeInt(c.req.query("page"), 1, 1, 10_000);
  const pageSize = parseSafeInt(c.req.query("page_size"), 20, 1, 100);
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const params: Array<string | number> = [];

  if (mine) {
    const header = c.req.header("Authorization");
    if (!header?.startsWith("Bearer ")) {
      return c.json({ detail: "Unauthorized" }, 401);
    }
    try {
      const authUser = await verifyToken(
        header.slice(7),
        "access",
        resolveClientPlatform(c) ?? "mobile",
      );
      params.push(Number(authUser.sub));
      where.push(`e.created_by = $${params.length}`);
      if (
        statusQuery &&
        ["draft", "pending", "validated", "rejected"].includes(statusQuery)
      ) {
        params.push(statusQuery);
        where.push(`e.status = $${params.length}`);
      }
    } catch {
      return c.json({ detail: "Token tidak valid" }, 401);
    }
  } else {
    // Endpoint publik hanya boleh mengembalikan entri terverifikasi
    params.push("validated");
    where.push(`e.status = $${params.length}`);
  }

  if (languageId) {
    params.push(languageId);
    where.push(`e.language_id = $${params.length}`);
  }
  if (type && ["kata", "frasa", "kalimat", "cerita"].includes(type)) {
    params.push(type);
    where.push(`e.type = $${params.length}`);
  }
  if (hasAudio) {
    where.push(`e.audio_url IS NOT NULL AND e.audio_url <> ''`);
  }
  if (q) {
    params.push(`%${q}%`);
    where.push(
      `(e.text_daerah ILIKE $${params.length} OR e.text_indonesia ILIKE $${params.length})`,
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS total FROM entries e ${whereSql}`,
    params,
  );

  params.push(pageSize, offset);
  const dataRes = await pool.query(
    `SELECT e.*,
            l.code AS language_code,
            l.name AS language_name,
            af.audio_source
     FROM entries e
     LEFT JOIN languages l ON l.id = e.language_id
     LEFT JOIN LATERAL (
       SELECT CASE WHEN speaker_role = 'tts' THEN 'tts' ELSE 'native' END AS audio_source
       FROM audio_files
       WHERE entry_id = e.id
       ORDER BY (speaker_role <> 'tts') DESC, created_at DESC
       LIMIT 1
     ) af ON TRUE
     ${whereSql}
     ORDER BY e.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  c.header("X-Total-Count", String(countRes.rows[0].total));
  return c.json(dataRes.rows);
});

app.get("/entries/:id", async (c) => {
  const id = parsePositiveInt(c.req.param("id"));
  if (!id) return c.json({ detail: "ID tidak valid" }, 400);

  const res = await pool.query(
    `SELECT e.*,
            l.code AS language_code,
            l.name AS language_name,
            af.audio_source
     FROM entries e
     LEFT JOIN languages l ON l.id = e.language_id
     LEFT JOIN LATERAL (
       SELECT CASE WHEN speaker_role = 'tts' THEN 'tts' ELSE 'native' END AS audio_source
       FROM audio_files
       WHERE entry_id = e.id
       ORDER BY (speaker_role <> 'tts') DESC, created_at DESC
       LIMIT 1
     ) af ON TRUE
     WHERE e.id = $1`,
    [id],
  );
  const entry = res.rows[0];
  if (!entry) return c.json({ detail: "Entri tidak ditemukan" }, 404);

  if (entry.status !== "validated") {
    const header = c.req.header("Authorization");
    if (!header?.startsWith("Bearer ")) {
      return c.json({ detail: "Entri tidak ditemukan" }, 404);
    }
    try {
      const authUser = await verifyToken(
        header.slice(7),
        "access",
        resolveClientPlatform(c) ?? "mobile",
      );
      const isAllowed =
        entry.created_by === Number(authUser.sub) ||
        authUser.role === "moderator" ||
        authUser.role === "admin";
      if (!isAllowed)
        return c.json({ detail: "Anda tidak memiliki akses" }, 403);
    } catch {
      return c.json({ detail: "Entri tidak ditemukan" }, 404);
    }
  }

  return c.json(entry);
});

const entrySchema = z.object({
  language_id: z.number().int().positive(),
  text_daerah: z.string().trim().min(1),
  text_indonesia: z.string().trim().min(1),
  type: z.enum(["kata", "frasa", "kalimat", "cerita"]),
  example: z.string().trim().max(500).optional().nullable(),
  source: z.string().trim().max(255).optional().nullable(),
});

app.post("/entries", requireAuth, async (c) => {
  const authUser = c.get("user");
  const parsed = entrySchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success)
    return c.json({ detail: parsed.error.issues[0]?.message }, 422);

  const res = await pool.query(
    `INSERT INTO entries (language_id, text_daerah, text_indonesia, type, example, source, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)
     RETURNING *`,
    [
      parsed.data.language_id,
      parsed.data.text_daerah,
      parsed.data.text_indonesia,
      parsed.data.type,
      parsed.data.example || null,
      parsed.data.source || null,
      Number(authUser.sub),
    ],
  );
  return c.json(res.rows[0], 201);
});

const updateOwnEntrySchema = z.object({
  text_daerah: z.string().trim().min(1).optional(),
  text_indonesia: z.string().trim().min(1).optional(),
  type: z.enum(["kata", "frasa", "kalimat", "cerita"]).optional(),
  example: z.string().trim().max(500).optional().nullable(),
  source: z.string().trim().max(255).optional().nullable(),
  status: z.enum(["draft", "pending"]).optional(),
});

app.patch("/entries/:id", requireAuth, async (c) => {
  const authUser = c.get("user");
  const id = parsePositiveInt(c.req.param("id"));
  if (!id) return c.json({ detail: "ID tidak valid" }, 400);

  const parsed = updateOwnEntrySchema.safeParse(
    await c.req.json().catch(() => ({})),
  );
  if (!parsed.success)
    return c.json({ detail: parsed.error.issues[0]?.message }, 422);

  const existing = await pool.query(`SELECT * FROM entries WHERE id = $1`, [
    id,
  ]);
  const entry = existing.rows[0];
  if (!entry) return c.json({ detail: "Entri tidak ditemukan" }, 404);
  if (entry.created_by !== Number(authUser.sub)) {
    return c.json(
      { detail: "Tidak boleh mengubah entri milik pengguna lain" },
      403,
    );
  }
  if (entry.status === "validated") {
    return c.json(
      { detail: "Entri terverifikasi tidak dapat diubah langsung" },
      409,
    );
  }

  const updated = await pool.query(
    `UPDATE entries
     SET text_daerah = COALESCE($1, text_daerah),
         text_indonesia = COALESCE($2, text_indonesia),
         type = COALESCE($3, type),
         example = COALESCE($4, example),
         source = COALESCE($5, source),
         status = COALESCE($6, status)
     WHERE id = $7
     RETURNING *`,
    [
      parsed.data.text_daerah ?? null,
      parsed.data.text_indonesia ?? null,
      parsed.data.type ?? null,
      parsed.data.example === undefined ? null : parsed.data.example,
      parsed.data.source === undefined ? null : parsed.data.source,
      parsed.data.status ?? null,
      id,
    ],
  );
  return c.json(updated.rows[0]);
});

app.delete("/entries/:id", requireAuth, async (c) => {
  const authUser = c.get("user");
  const id = parsePositiveInt(c.req.param("id"));
  if (!id) return c.json({ detail: "ID tidak valid" }, 400);

  const existing = await pool.query(
    `SELECT created_by, status FROM entries WHERE id = $1`,
    [id],
  );
  const entry = existing.rows[0];
  if (!entry) return c.json({ detail: "Entri tidak ditemukan" }, 404);
  if (entry.created_by !== Number(authUser.sub)) {
    return c.json({ detail: "Anda tidak memiliki akses" }, 403);
  }
  if (entry.status !== "draft") {
    return c.json(
      { detail: "Hanya entri berstatus draft yang dapat dihapus" },
      409,
    );
  }

  await pool.query(`DELETE FROM entries WHERE id = $1`, [id]);
  return c.json({ ok: true });
});

// --- AUDIO UPLOAD (Disk lokal untuk dev; gunakan object storage di produksi) ---
app.post("/audio/upload", uploadRateLimit, requireAuth, async (c) => {
  const authUser = c.get("user");
  const formData = await c.req.formData().catch(() => null);
  if (!formData)
    return c.json({ detail: "Multipart form-data tidak valid" }, 400);

  const entryId = parsePositiveInt(String(formData.get("entry_id") ?? ""));
  const speakerRole = String(formData.get("speaker_role") ?? "contributor")
    .trim()
    .slice(0, 50);
  const file = formData.get("file");

  if (!entryId || !(file instanceof File)) {
    return c.json({ detail: "entry_id dan file audio wajib diisi" }, 422);
  }

  const baseMime = file.type.split(";")[0].trim().toLowerCase();
  const ext = ALLOWED_AUDIO_MIME[baseMime];
  if (!ext) {
    return c.json(
      {
        detail:
          "Format audio tidak didukung. Gunakan webm, m4a, ogg, mp3, atau wav.",
      },
      422,
    );
  }
  if (file.size === 0 || file.size > MAX_AUDIO_BYTES) {
    return c.json(
      { detail: "Ukuran file audio melebihi batas (maks 10 MB)." },
      422,
    );
  }

  const entryRes = await pool.query(
    `SELECT created_by FROM entries WHERE id = $1`,
    [entryId],
  );
  const entry = entryRes.rows[0];
  if (!entry) return c.json({ detail: "Entri tidak ditemukan" }, 404);
  if (
    entry.created_by !== Number(authUser.sub) &&
    authUser.role !== "moderator" &&
    authUser.role !== "admin"
  ) {
    return c.json({ detail: "Tidak memiliki akses ke entri ini" }, 403);
  }

  const fileBytes = new Uint8Array(await file.arrayBuffer());
  if (!verifyAudioMagicBytes(fileBytes, ext)) {
    return c.json(
      { detail: "Isi file tidak sesuai format audio yang diizinkan." },
      422,
    );
  }

  await mkdir(UPLOAD_DIR, { recursive: true });
  const filename = `${randomUUID()}.${ext}`;
  const storagePath = join(UPLOAD_DIR, filename);
  await writeFile(storagePath, fileBytes);

  const origin = new URL(c.req.url).origin;
  const audioUrl = `${origin}/audio/${filename}`;

  const insertRes = await pool.query(
    `INSERT INTO audio_files (entry_id, speaker_role, mime_type, storage_path)
     VALUES ($1, $2, $3, $4)
     RETURNING id, entry_id, speaker_role, mime_type, embedding_computed, created_at`,
    [entryId, speakerRole, baseMime, storagePath],
  );

  await pool.query(`UPDATE entries SET audio_url = $1 WHERE id = $2`, [
    audioUrl,
    entryId,
  ]);
  return c.json({ ...insertRes.rows[0], audio_url: audioUrl }, 201);
});

app.get("/audio/:filename", async (c) => {
  const safeName = basename(c.req.param("filename"));
  const match = safeName.match(
    /^(?:[a-f0-9-]+|tts-(?:\d+-)?[a-f0-9]+)\.(webm|m4a|ogg|mp3|wav)$/,
  );
  if (!match) return c.json({ detail: "File tidak ditemukan" }, 404);

  try {
    const data = await readFile(join(UPLOAD_DIR, safeName));
    return new Response(data, {
      headers: {
        "Content-Type": EXT_TO_MIME[match[1]] || "application/octet-stream",
        "Content-Disposition": `inline; filename="${safeName}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return c.json({ detail: "File tidak ditemukan" }, 404);
  }
});

// --- AI ENDPOINTS (Fallback 503 default sebelum provider AI disambungkan) ---
app.post("/ai/transcribe", requireAuth, async (c) => {
  if (process.env.ENABLE_AI_STUB === "true") {
    return c.json({ text: "[stub] transkripsi lokal sementara" });
  }
  return c.json({ detail: "Layanan transkripsi AI belum diaktifkan." }, 503);
});

app.post("/ai/score", requireAuth, async (c) => {
  if (process.env.ENABLE_AI_STUB === "true") {
    return c.json({ score: 85, label: "excellent" });
  }
  return c.json(
    { detail: "Layanan penilaian pelafalan AI belum diaktifkan." },
    503,
  );
});

app.get("/ai/tts", ttsRateLimit, async (c) => {
  const text = (c.req.query("text") || "").trim().slice(0, 240);
  const lang = (c.req.query("lang") || "jv")
    .trim()
    .toLowerCase()
    .replace(/[^a-z-]/g, "");
  const entryId = parsePositiveInt(c.req.query("entry_id"));

  if (!text) {
    return c.json({ detail: "Parameter text wajib diisi." }, 422);
  }

  await mkdir(UPLOAD_DIR, { recursive: true });
  const hash = createHash("sha1")
    .update(`${lang}:${text.toLowerCase()}`)
    .digest("hex")
    .slice(0, 16);
  const filename = entryId ? `tts-${entryId}-${hash}.wav` : `tts-${hash}.wav`;
  const storagePath = join(UPLOAD_DIR, filename);

  // 1. Layani dari cache disk jika sudah pernah digenerate
  if (existsSync(storagePath)) {
    const data = await readFile(storagePath);
    return new Response(data, {
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "public, max-age=604800",
        "X-Audio-Source": "tts-cache",
      },
    });
  }

  // 2. Generate via Meta MMS-TTS jika diaktifkan di .env
  if (process.env.ENABLE_MMS_TTS !== "true") {
    return c.json(
      {
        detail:
          "Layanan Meta MMS-TTS lokal belum diaktifkan (set ENABLE_MMS_TTS=true).",
      },
      503,
    );
  }

  try {
    await synthesizeWithMmsTts(text, lang, storagePath);

    if (entryId) {
      const origin = new URL(c.req.url).origin;
      const audioUrl = `${origin}/audio/${filename}`;
      await pool.query(
        `INSERT INTO audio_files (entry_id, speaker_role, mime_type, storage_path)
         VALUES ($1, 'tts', 'audio/wav', $2)`,
        [entryId, storagePath],
      );
      // Jangan menimpa rekaman penutur asli
      await pool.query(
        `UPDATE entries SET audio_url = $1 WHERE id = $2 AND (audio_url IS NULL OR audio_url = '')`,
        [audioUrl, entryId],
      );
    }

    const data = await readFile(storagePath);
    return new Response(data, {
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "public, max-age=604800",
        "X-Audio-Source": "mms-tts",
      },
    });
  } catch (err) {
    return c.json(
      {
        detail: `Gagal menjalankan Meta MMS-TTS: ${err instanceof Error ? err.message : "error"}`,
      },
      503,
    );
  }
});

// --- MODERATION & ADMIN ---
app.get(
  "/admin/entries",
  requireAuth,
  requireRole("moderator", "admin"),
  async (c) => {
    const status = c.req.query("status") || "pending";
    const res = await pool.query(
      `SELECT e.*,
            l.name AS language_name,
            l.code AS language_code,
            u.name AS contributor_name,
            af.audio_source
     FROM entries e
     LEFT JOIN languages l ON l.id = e.language_id
     LEFT JOIN users u ON u.id = e.created_by
     LEFT JOIN LATERAL (
       SELECT CASE WHEN speaker_role = 'tts' THEN 'tts' ELSE 'native' END AS audio_source
       FROM audio_files
       WHERE entry_id = e.id
       ORDER BY (speaker_role <> 'tts') DESC, created_at DESC
       LIMIT 1
     ) af ON TRUE
     WHERE e.status = $1
     ORDER BY e.created_at ASC`,
      [status],
    );
    c.header("X-Total-Count", String(res.rows.length));
    return c.json(res.rows);
  },
);

app.patch(
  "/admin/entries/:id",
  requireAuth,
  requireRole("moderator", "admin"),
  async (c) => {
    const authUser = c.get("user");
    const id = parsePositiveInt(c.req.param("id"));
    if (!id) return c.json({ detail: "ID tidak valid" }, 400);

    const body = (await c.req.json().catch(() => ({}))) as {
      status?: "validated" | "rejected";
      validator_note?: string | null;
    };
    if (body.status !== "validated" && body.status !== "rejected") {
      return c.json({ detail: "Status harus validated atau rejected" }, 422);
    }

    const prev = await pool.query(`SELECT status FROM entries WHERE id = $1`, [
      id,
    ]);
    if (!prev.rows[0]) return c.json({ detail: "Entri tidak ditemukan" }, 404);

    const updated = await pool.query(
      `UPDATE entries SET status = $1, validator_note = $2 WHERE id = $3 RETURNING *`,
      [body.status, body.validator_note ?? null, id],
    );

    await pool.query(
      `INSERT INTO audit_logs (actor_id, entry_id, old_status, new_status, note)
     VALUES ($1, $2, $3, $4, $5)`,
      [
        Number(authUser.sub),
        id,
        prev.rows[0].status,
        body.status,
        body.validator_note ?? null,
      ],
    );

    return c.json(updated.rows[0]);
  },
);

app.get(
  "/admin/stats",
  requireAuth,
  requireRole("moderator", "admin"),
  async (c) => {
    const [
      entriesRes,
      typeRes,
      langRes,
      audioRes,
      audioCoverageRes,
      usersRoleRes,
      totalsRes,
      quizStatsRes,
      contribRes,
    ] = await Promise.all([
      pool.query(
        `SELECT status, COUNT(*)::int AS count FROM entries GROUP BY status ORDER BY status ASC`,
      ),
      pool.query(
        `SELECT type, COUNT(*)::int AS count FROM entries GROUP BY type ORDER BY count DESC`,
      ),
      pool.query(
        `SELECT l.id, l.code, l.name,
              COUNT(e.id)::int AS total_entries,
              COUNT(e.id) FILTER (WHERE e.status = 'validated')::int AS validated_entries,
              COUNT(e.id) FILTER (WHERE e.status = 'pending')::int AS pending_entries,
              COUNT(e.id) FILTER (WHERE e.audio_url IS NOT NULL AND e.audio_url <> '')::int AS audio_entries
       FROM languages l
       LEFT JOIN entries e ON e.language_id = l.id
       GROUP BY l.id, l.code, l.name
       ORDER BY total_entries DESC, l.id ASC`,
      ),
      pool.query(`SELECT COUNT(*)::int AS total FROM audio_files`),
      pool.query(
        `SELECT
         COUNT(*) FILTER (WHERE af.audio_source = 'native')::int AS native,
         COUNT(*) FILTER (WHERE af.audio_source = 'tts')::int AS tts,
         COUNT(*) FILTER (WHERE af.audio_source IS NULL AND (e.audio_url IS NULL OR e.audio_url = ''))::int AS none
       FROM entries e
       LEFT JOIN LATERAL (
         SELECT CASE WHEN speaker_role = 'tts' THEN 'tts' ELSE 'native' END AS audio_source
         FROM audio_files
         WHERE entry_id = e.id
         ORDER BY (speaker_role <> 'tts') DESC, created_at DESC
         LIMIT 1
       ) af ON TRUE`,
      ),
      pool.query(
        `SELECT role, COUNT(*)::int AS count FROM users GROUP BY role ORDER BY role ASC`,
      ),
      pool.query(
        `SELECT
         (SELECT COUNT(*)::int FROM users) AS total_users,
         (SELECT COUNT(*)::int FROM languages WHERE active = TRUE) AS total_languages,
         (SELECT COUNT(*)::int FROM entries) AS total_entries,
         (SELECT COUNT(*)::int FROM missions WHERE is_active = TRUE) AS total_missions,
         (SELECT COUNT(*)::int FROM audit_logs) AS total_audit_logs`,
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total_attempts,
              COALESCE(ROUND(AVG(score))::int, 0) AS avg_score
       FROM quiz_progress`,
      ),
      pool.query(
        `SELECT COUNT(DISTINCT created_by)::int AS active_contributors FROM entries`,
      ),
    ]);

    const totals = totalsRes.rows[0] ?? {};
    const quiz = quizStatsRes.rows[0] ?? { total_attempts: 0, avg_score: 0 };

    return c.json({
      entries_by_status: entriesRes.rows,
      entries_by_type: typeRes.rows,
      entries_by_language: langRes.rows,
      audio_coverage: audioCoverageRes.rows[0] ?? {
        native: 0,
        tts: 0,
        none: 0,
      },
      users_by_role: usersRoleRes.rows,
      total_audio: audioRes.rows[0]?.total ?? 0,
      active_contributors: contribRes.rows[0]?.active_contributors ?? 0,
      totals: {
        total_users: totals.total_users ?? 0,
        total_languages: totals.total_languages ?? 0,
        total_entries: totals.total_entries ?? 0,
        total_missions: totals.total_missions ?? 0,
        total_audit_logs: totals.total_audit_logs ?? 0,
        total_quiz_attempts: quiz.total_attempts ?? 0,
        avg_quiz_score: quiz.avg_score ?? 0,
      },
    });
  },
);

app.get(
  "/admin/audit-logs",
  requireAuth,
  requireRole("moderator", "admin"),
  async (c) => {
    const limit = Math.min(
      100,
      Math.max(1, Number(c.req.query("limit") || 30)),
    );
    const res = await pool.query(
      `SELECT a.id, a.actor_id, a.entry_id, a.old_status, a.new_status, a.note, a.created_at,
            u.name AS actor_name,
            u.role AS actor_role,
            e.text_daerah,
            l.name AS language_name
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     LEFT JOIN entries e ON e.id = a.entry_id
     LEFT JOIN languages l ON l.id = e.language_id
     ORDER BY a.created_at DESC
     LIMIT $1`,
      [limit],
    );
    return c.json(res.rows);
  },
);

app.get("/admin/users", requireAuth, requireRole("admin"), async (c) => {
  const res = await pool.query(
    `SELECT u.id, u.name, u.email, u.role, u.status, u.created_at,
            COUNT(e.id)::int AS total_entries,
            COUNT(e.id) FILTER (WHERE e.status = 'validated')::int AS validated_entries
     FROM users u
     LEFT JOIN entries e ON e.created_by = u.id
     GROUP BY u.id
     ORDER BY u.id ASC`,
  );
  return c.json(res.rows);
});

app.patch("/admin/users/:id", requireAuth, requireRole("admin"), async (c) => {
  const authUser = c.get("user");
  const id = parsePositiveInt(c.req.param("id"));
  if (!id) return c.json({ detail: "ID tidak valid" }, 400);

  const schema = z.object({
    role: z.enum(["user", "moderator", "admin"]).optional(),
    status: z.enum(["active", "inactive", "suspended"]).optional(),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success)
    return c.json(
      { detail: parsed.error.issues[0]?.message ?? "Data tidak valid" },
      422,
    );

  if (
    id === Number(authUser.sub) &&
    (parsed.data.status === "suspended" ||
      (parsed.data.role && parsed.data.role !== "admin"))
  ) {
    return c.json(
      {
        detail:
          "Tidak dapat menurunkan role atau menonaktifkan akun admin sendiri.",
      },
      409,
    );
  }

  const res = await pool.query(
    `UPDATE users
     SET role = COALESCE($1, role),
         status = COALESCE($2, status)
     WHERE id = $3
     RETURNING id, name, email, role, status, created_at`,
    [parsed.data.role ?? null, parsed.data.status ?? null, id],
  );
  if (!res.rows[0]) return c.json({ detail: "User tidak ditemukan" }, 404);
  return c.json(res.rows[0]);
});

app.get(
  "/admin/leaderboard",
  requireAuth,
  requireRole("moderator", "admin"),
  async (c) => {
    const res = await pool.query(
      `SELECT u.id, u.name, COUNT(e.id)::int AS validated_entries
     FROM users u
     JOIN entries e ON e.created_by = u.id AND e.status = 'validated'
     GROUP BY u.id, u.name
     ORDER BY validated_entries DESC
     LIMIT 20`,
    );
    return c.json(res.rows);
  },
);

// --- QUIZ PROGRESS & MISSIONS ---
app.get("/quiz/progress", requireAuth, async (c) => {
  const authUser = c.get("user");
  const res = await pool.query(
    `SELECT * FROM quiz_progress WHERE user_id = $1 ORDER BY attempted_at DESC`,
    [Number(authUser.sub)],
  );
  return c.json(res.rows);
});

app.post("/quiz/progress", requireAuth, async (c) => {
  const authUser = c.get("user");
  const body = (await c.req.json().catch(() => ({}))) as {
    entry_id: number;
    score: number;
    streak_data?: Record<string, unknown>;
  };
  const entryId = parsePositiveInt(String(body.entry_id));
  if (!entryId || typeof body.score !== "number") {
    return c.json({ detail: "entry_id dan score wajib valid" }, 422);
  }
  const clampedScore = Math.max(0, Math.min(100, Math.round(body.score)));
  const res = await pool.query(
    `INSERT INTO quiz_progress (user_id, entry_id, score, streak_data)
     VALUES ($1, $2, $3, $4::jsonb) RETURNING *`,
    [
      Number(authUser.sub),
      entryId,
      clampedScore,
      JSON.stringify(body.streak_data ?? {}),
    ],
  );
  return c.json(res.rows[0], 201);
});

app.get("/missions", async (c) => {
  const languageId = parsePositiveInt(c.req.query("language_id"));
  const res = languageId
    ? await pool.query(
        `SELECT * FROM missions WHERE is_active = TRUE AND language_id = $1 ORDER BY id ASC`,
        [languageId],
      )
    : await pool.query(
        `SELECT * FROM missions WHERE is_active = TRUE ORDER BY id ASC`,
      );
  return c.json(res.rows);
});

if (!process.env.VERCEL) {
  const port = Number(process.env.PORT || 8000);
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`NusaBahasa API berjalan di http://localhost:${info.port}`);
  });
}

export default app;
