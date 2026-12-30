import { SignJWT, jwtVerify } from 'jose';
import type { Context, Next } from 'hono';
import { pool } from './db.js';

export type UserRole = 'user' | 'moderator' | 'admin';
export type ClientPlatform = 'mobile' | 'moderator' | 'admin';

export interface AuthPayload {
  sub: string;
  email: string;
  role: UserRole;
  platform: ClientPlatform;
  type: 'access' | 'refresh';
}

const rawSecret = process.env.JWT_SECRET?.trim();
if (process.env.NODE_ENV === 'production' && (!rawSecret || rawSecret.length < 32)) {
  throw new Error(
    'SECURITY: JWT_SECRET wajib diisi minimal 32 karakter pada mode produksi.'
  );
}

const secret = new TextEncoder().encode(
  rawSecret || 'dev-only-secret-change-in-production-min-32-chars'
);

const JWT_ISSUER = 'nusabahasa-api';
const VALID_ROLES = new Set<UserRole>(['user', 'moderator', 'admin']);

export const PLATFORM_AUDIENCE: Record<ClientPlatform, string> = {
  mobile: 'nusabahasa-mobile',
  moderator: 'nusabahasa-moderator',
  admin: 'nusabahasa-admin',
};

export const ROLE_TO_PLATFORM: Record<UserRole, ClientPlatform> = {
  user: 'mobile',
  moderator: 'moderator',
  admin: 'admin',
};

export const PLATFORM_LABEL: Record<ClientPlatform, string> = {
  mobile: 'Aplikasi Pengguna (Mobile)',
  moderator: 'Platform Moderator',
  admin: 'Dashboard Admin',
};

export const ROLE_LABEL: Record<UserRole, string> = {
  user: 'Pengguna',
  moderator: 'Moderator',
  admin: 'Admin',
};

export function resolveClientPlatform(c: Context): ClientPlatform | null {
  const raw = (c.req.header('X-Client-App') || '').trim().toLowerCase();
  if (raw === 'mobile' || raw === 'moderator' || raw === 'admin') {
    return raw;
  }
  return null;
}

export function getPlatformMismatchMessage(role: UserRole, platform: ClientPlatform): string {
  const targetPlatform = PLATFORM_LABEL[ROLE_TO_PLATFORM[role]];
  return `Akun ${ROLE_LABEL[role]} tidak dapat masuk ke ${PLATFORM_LABEL[platform]}. Silakan gunakan ${targetPlatform}.`;
}

export function isRoleAllowedOnPlatform(role: UserRole, platform: ClientPlatform): boolean {
  return ROLE_TO_PLATFORM[role] === platform;
}

export async function signAccessToken(
  payload: Omit<AuthPayload, 'type'>
): Promise<string> {
  return new SignJWT({
    email: payload.email,
    role: payload.role,
    platform: payload.platform,
    type: 'access',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setIssuer(JWT_ISSUER)
    .setAudience(PLATFORM_AUDIENCE[payload.platform])
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(secret);
}

export async function signRefreshToken(
  payload: Omit<AuthPayload, 'type'>
): Promise<string> {
  return new SignJWT({
    email: payload.email,
    role: payload.role,
    platform: payload.platform,
    type: 'refresh',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setIssuer(JWT_ISSUER)
    .setAudience(PLATFORM_AUDIENCE[payload.platform])
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(secret);
}

export async function verifyToken(
  token: string,
  expectedType: 'access' | 'refresh' = 'access',
  expectedPlatform?: ClientPlatform
): Promise<AuthPayload> {
  const { payload } = await jwtVerify(token, secret, {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    ...(expectedPlatform
      ? { audience: PLATFORM_AUDIENCE[expectedPlatform] }
      : {
          audience: [
            PLATFORM_AUDIENCE.mobile,
            PLATFORM_AUDIENCE.moderator,
            PLATFORM_AUDIENCE.admin,
          ],
        }),
  });

  if (payload.type !== expectedType) {
    throw new Error('Tipe token tidak sesuai');
  }

  const sub = String(payload.sub ?? '');
  const subNum = Number(sub);
  if (!Number.isInteger(subNum) || subNum <= 0) {
    throw new Error('Subject token tidak valid');
  }

  const role = String(payload.role ?? '') as UserRole;
  if (!VALID_ROLES.has(role)) {
    throw new Error('Role token tidak valid');
  }

  const platform = String(payload.platform ?? '') as ClientPlatform;
  if (platform !== 'mobile' && platform !== 'moderator' && platform !== 'admin') {
    throw new Error('Platform token tidak valid');
  }

  if (expectedPlatform && platform !== expectedPlatform) {
    throw new Error('Token tidak berlaku untuk platform ini');
  }

  if (!isRoleAllowedOnPlatform(role, platform)) {
    throw new Error('Role dan platform token tidak cocok');
  }

  return {
    sub,
    email: String(payload.email ?? ''),
    role,
    platform,
    type: expectedType,
  };
}

export async function requireAuth(c: Context, next: Next) {
  const header = c.req.header('Authorization');
  if (!header?.startsWith('Bearer ')) {
    return c.json({ detail: 'Unauthorized' }, 401);
  }
  const token = header.slice(7).trim();
  if (!token) {
    return c.json({ detail: 'Unauthorized' }, 401);
  }

  const headerPlatform = resolveClientPlatform(c);

  try {
    const tokenUser = await verifyToken(token, 'access', headerPlatform ?? undefined);

    // Verifikasi status & role terbaru di database agar pencabutan/suspensi langsung berlaku
    const userRes = await pool.query(
      `SELECT id, email, role, status FROM users WHERE id = $1`,
      [Number(tokenUser.sub)]
    );
    const dbUser = userRes.rows[0];
    if (!dbUser || dbUser.status !== 'active') {
      return c.json({ detail: 'Akun tidak aktif atau sesi tidak valid' }, 401);
    }

    const dbRole = dbUser.role as UserRole;
    if (!isRoleAllowedOnPlatform(dbRole, tokenUser.platform)) {
      return c.json(
        { detail: getPlatformMismatchMessage(dbRole, tokenUser.platform) },
        403
      );
    }

    c.set('user', {
      sub: String(dbUser.id),
      email: dbUser.email,
      role: dbRole,
      platform: tokenUser.platform,
      type: 'access',
    });
    await next();
  } catch {
    return c.json({ detail: 'Token tidak valid atau tidak sesuai dengan platform ini' }, 401);
  }
}

export function requireRole(...roles: UserRole[]) {
  return async (c: Context, next: Next) => {
    const user = c.get('user') as AuthPayload | undefined;
    if (!user || !roles.includes(user.role)) {
      return c.json({ detail: 'Anda tidak memiliki akses' }, 403);
    }
    await next();
  };
}
