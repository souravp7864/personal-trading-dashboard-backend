import crypto from "crypto";
import fs from "fs";
import path from "path";
import { getPool, isPostgresEnabled, runPgWrite } from "../db/postgres";

export type UserRole = "SUPER_ADMIN" | "ADMIN";

export interface StoredUser {
  id: string;
  username: string;
  role: UserRole;
  salt: string;
  passwordHash: string;
  createdAt: string;
}

export interface SafeUser {
  id: string;
  username: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthTokenPayload {
  sub: string;
  username: string;
  role: UserRole;
  exp: number;
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const SECRET_FILE = path.join(DATA_DIR, "auth_secret.txt");
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

let cachedAuthSecret: string | null = null;

function getAuthSecret(): string {
  if (cachedAuthSecret) return cachedAuthSecret;
  if (process.env.AUTH_SECRET && process.env.AUTH_SECRET.trim().length >= 16) {
    cachedAuthSecret = process.env.AUTH_SECRET.trim();
    return cachedAuthSecret;
  }
  ensureDataDir();
  if (fs.existsSync(SECRET_FILE)) {
    const existing = fs.readFileSync(SECRET_FILE, "utf-8").trim();
    if (existing.length >= 16) {
      cachedAuthSecret = existing;
      return existing;
    }
  }
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(SECRET_FILE, generated, "utf-8");
  cachedAuthSecret = generated;
  return generated;
}

function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, actualSalt, 64).toString("hex");
  return { salt: actualSalt, hash };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHash, "hex");
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

function toSafeUser(user: StoredUser): SafeUser {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
  };
}

export class AuthService {
  private static users: StoredUser[] = [];
  private static initialized = false;

  public static async initFromPostgres(): Promise<void> {
    const pool = getPool();
    if (!isPostgresEnabled() || !pool) return;

    if (process.env.AUTH_SECRET && process.env.AUTH_SECRET.trim().length >= 16) {
      cachedAuthSecret = process.env.AUTH_SECRET.trim();
    } else {
      const secretRes = await pool.query<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'auth_secret'"
      );
      if (secretRes.rows[0]?.value && secretRes.rows[0].value.length >= 16) {
        cachedAuthSecret = secretRes.rows[0].value;
      } else {
        const generated = getAuthSecret();
        await pool.query(
          `INSERT INTO app_settings (key, value) VALUES ('auth_secret', $1)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [generated]
        );
        cachedAuthSecret = generated;
      }
    }

    const res = await pool.query<{
      id: string;
      username: string;
      role: UserRole;
      salt: string;
      password_hash: string;
      created_at: Date | string;
    }>("SELECT id, username, role, salt, password_hash, created_at FROM users ORDER BY created_at ASC");

    this.users = res.rows.map((r) => ({
      id: r.id,
      username: r.username,
      role: r.role,
      salt: r.salt,
      passwordHash: r.password_hash,
      createdAt:
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }));

    if (this.users.length === 0) {
      const defaultUser = (process.env.SUPER_ADMIN_USERNAME || "superadmin").trim();
      const defaultPass = process.env.SUPER_ADMIN_PASSWORD || "SuperAdmin@123";
      const { salt, hash } = hashPassword(defaultPass);
      const seeded: StoredUser = {
        id: `usr_${crypto.randomUUID()}`,
        username: defaultUser,
        role: "SUPER_ADMIN",
        salt,
        passwordHash: hash,
        createdAt: new Date().toISOString(),
      };
      this.users = [seeded];
      await pool.query(
        `INSERT INTO users (id, username, role, salt, password_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [seeded.id, seeded.username, seeded.role, seeded.salt, seeded.passwordHash, seeded.createdAt]
      );
      console.log(
        `[AuthService] Seeded default SUPER_ADMIN account ("${defaultUser}") in PostgreSQL.`
      );
    }

    this.initialized = true;
  }

  private static ensureInitialized() {
    if (this.initialized) return;
    ensureDataDir();
    try {
      if (fs.existsSync(USERS_FILE)) {
        const raw = fs.readFileSync(USERS_FILE, "utf-8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.users = parsed;
        }
      }
    } catch (err) {
      console.error("[AuthService] Failed to read users.json:", err);
      this.users = [];
    }

    if (this.users.length === 0) {
      const defaultUser = (process.env.SUPER_ADMIN_USERNAME || "superadmin").trim();
      const defaultPass = process.env.SUPER_ADMIN_PASSWORD || "SuperAdmin@123";
      const { salt, hash } = hashPassword(defaultPass);
      this.users = [
        {
          id: `usr_${crypto.randomUUID()}`,
          username: defaultUser,
          role: "SUPER_ADMIN",
          salt,
          passwordHash: hash,
          createdAt: new Date().toISOString(),
        },
      ];
      this.persist();
      console.log(
        `[AuthService] Seeded default SUPER_ADMIN account ("${defaultUser}"). Please change the password or configure SUPER_ADMIN_PASSWORD in .env.`
      );
    }

    this.initialized = true;
  }

  private static persist() {
    if (isPostgresEnabled()) return;
    ensureDataDir();
    fs.writeFileSync(USERS_FILE, JSON.stringify(this.users, null, 2), "utf-8");
  }

  public static authenticate(
    username: string,
    password: string
  ): { token: string; user: SafeUser } | null {
    this.ensureInitialized();
    const cleanName = username.trim().toLowerCase();
    const found = this.users.find((u) => u.username.toLowerCase() === cleanName);
    if (!found) return null;
    if (!verifyPassword(password, found.salt, found.passwordHash)) return null;

    const payload: AuthTokenPayload = {
      sub: found.id,
      username: found.username,
      role: found.role,
      exp: Date.now() + TOKEN_TTL_MS,
    };
    const token = this.signToken(payload);
    return { token, user: toSafeUser(found) };
  }

  public static signToken(payload: AuthTokenPayload): string {
    const body = Buffer.from(JSON.stringify(payload), "utf-8").toString("base64url");
    const sig = crypto
      .createHmac("sha256", getAuthSecret())
      .update(body)
      .digest("base64url");
    return `${body}.${sig}`;
  }

  public static verifyToken(token: string): SafeUser | null {
    this.ensureInitialized();
    if (!token || !token.includes(".")) return null;
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;

    const expectedSig = crypto
      .createHmac("sha256", getAuthSecret())
      .update(body)
      .digest("base64url");

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    try {
      const payload = JSON.parse(
        Buffer.from(body, "base64url").toString("utf-8")
      ) as AuthTokenPayload;
      if (!payload.exp || Date.now() > payload.exp) return null;
      const user = this.users.find((u) => u.id === payload.sub);
      return user ? toSafeUser(user) : null;
    } catch {
      return null;
    }
  }

  public static listUsers(): SafeUser[] {
    this.ensureInitialized();
    return this.users.map(toSafeUser);
  }

  public static createUser(params: {
    username: string;
    password: string;
    role: UserRole;
  }): SafeUser {
    this.ensureInitialized();
    const cleanUsername = params.username.trim();
    if (cleanUsername.length < 3 || cleanUsername.length > 32) {
      throw new Error("Username must be between 3 and 32 characters.");
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(cleanUsername)) {
      throw new Error("Username can only contain letters, numbers, '_', '.', and '-'.");
    }
    if (!params.password || params.password.length < 6) {
      throw new Error("Password must be at least 6 characters.");
    }
    if (params.role !== "SUPER_ADMIN" && params.role !== "ADMIN") {
      throw new Error("Role must be SUPER_ADMIN or ADMIN.");
    }
    const exists = this.users.some(
      (u) => u.username.toLowerCase() === cleanUsername.toLowerCase()
    );
    if (exists) {
      throw new Error(`Username "${cleanUsername}" already exists.`);
    }

    const { salt, hash } = hashPassword(params.password);
    const newUser: StoredUser = {
      id: `usr_${crypto.randomUUID()}`,
      username: cleanUsername,
      role: params.role,
      salt,
      passwordHash: hash,
      createdAt: new Date().toISOString(),
    };
    this.users.push(newUser);
    this.persist();
    runPgWrite("insertUser", (p) =>
      p.query(
        `INSERT INTO users (id, username, role, salt, password_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          newUser.id,
          newUser.username,
          newUser.role,
          newUser.salt,
          newUser.passwordHash,
          newUser.createdAt,
        ]
      )
    );
    return toSafeUser(newUser);
  }

  public static deleteUser(targetId: string, requesterId: string): void {
    this.ensureInitialized();
    if (targetId === requesterId) {
      throw new Error("You cannot delete your own active account.");
    }
    const target = this.users.find((u) => u.id === targetId);
    if (!target) {
      throw new Error("User not found.");
    }
    if (target.role === "SUPER_ADMIN") {
      const superCount = this.users.filter((u) => u.role === "SUPER_ADMIN").length;
      if (superCount <= 1) {
        throw new Error("Cannot delete the last SUPER_ADMIN account.");
      }
    }
    this.users = this.users.filter((u) => u.id !== targetId);
    this.persist();
    runPgWrite("deleteUser", (p) => p.query("DELETE FROM users WHERE id = $1", [targetId]));
  }
}
