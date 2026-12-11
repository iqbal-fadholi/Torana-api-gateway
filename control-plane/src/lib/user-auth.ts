import crypto from "node:crypto";
import { count, eq, or, sql } from "drizzle-orm";
import { ensureDatabaseSchema, getDb, users } from "@/db";

function scryptDerive(
  password: string,
  salt: string,
  keylen: number,
  options: crypto.ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
export const DEFAULT_SESSION_TTL_SECS = 60 * 60 * 24;
export const REMEMBER_ME_SESSION_TTL_SECS = 60 * 60 * 24 * 7;

export type UserRow = typeof users.$inferSelect;

export interface PublicUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  status: string;
  mustChangePassword: boolean;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function sanitizeUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.displayName,
    status: row.status,
    mustChangePassword: row.mustChangePassword,
    failedLoginAttempts: row.failedLoginAttempts,
    lockedUntil: row.lockedUntil ? row.lockedUntil.toISOString() : null,
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptDerive(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];

  if (
    !Number.isInteger(n) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    !salt ||
    !expectedHex
  ) {
    return false;
  }

  try {
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (expectedBuf.length === 0) return false;
    const derived = await scryptDerive(password, salt, expectedBuf.length, {
      N: n,
      r,
      p,
    });
    if (derived.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

export async function countUsers(): Promise<number> {
  await ensureDatabaseSchema();
  const db = getDb();
  const [row] = await db.select({ value: count() }).from(users);
  return Number(row?.value ?? 0);
}

export async function isSetupRequired(): Promise<boolean> {
  return (await countUsers()) === 0;
}

export async function findUserByIdentifier(
  identifier: string
): Promise<UserRow | null> {
  await ensureDatabaseSchema();
  const db = getDb();
  const normalized = identifier.trim().toLowerCase();
  if (!normalized) return null;

  const [row] = await db
    .select()
    .from(users)
    .where(
      or(
        sql`LOWER(${users.username}) = ${normalized}`,
        sql`LOWER(${users.email}) = ${normalized}`
      )
    )
    .limit(1);

  return row ?? null;
}

export async function findUserByUsername(
  username: string
): Promise<UserRow | null> {
  await ensureDatabaseSchema();
  const db = getDb();
  const normalized = username.trim().toLowerCase();
  if (!normalized) return null;

  const [row] = await db
    .select()
    .from(users)
    .where(sql`LOWER(${users.username}) = ${normalized}`)
    .limit(1);

  return row ?? null;
}

export async function findUserById(id: string): Promise<UserRow | null> {
  await ensureDatabaseSchema();
  const db = getDb();
  const [row] = await db
    .select()
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return row ?? null;
}

export function isUserLocked(user: Pick<UserRow, "lockedUntil">): boolean {
  return Boolean(user.lockedUntil && user.lockedUntil.getTime() > Date.now());
}

export function shouldUseSecureCookie(request?: Request): boolean {
  const explicit = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (explicit === "true" || explicit === "1") return true;
  if (explicit === "false" || explicit === "0") return false;

  if (request) {
    const forwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto) {
      return forwardedProto === "https";
    }
    try {
      return new URL(request.url).protocol === "https:";
    } catch {
      // Fallback below
    }
  }
  return false;
}
