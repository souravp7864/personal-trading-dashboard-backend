import crypto from "crypto";
import fs from "fs";
import path from "path";
import { getPool, isPostgresEnabled, runPgWrite } from "../db/postgres";
import type { SafeUser } from "./authService";

export interface SavedPineScript {
  id: string;
  userId: string;
  creatorUsername: string;
  name: string;
  code: string;
  createdAt: string;
  updatedAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const SCRIPTS_FILE = path.join(DATA_DIR, "pine_scripts.json");

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export class PineScriptService {
  private static scripts: SavedPineScript[] = [];
  private static initialized = false;

  public static async initFromPostgres(): Promise<void> {
    const pool = getPool();
    if (!isPostgresEnabled() || !pool) return;

    const res = await pool.query<{
      id: string;
      user_id: string;
      creator_username: string;
      name: string;
      code: string;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT id, user_id, creator_username, name, code, created_at, updated_at
       FROM pine_scripts
       ORDER BY updated_at DESC`
    );

    this.scripts = res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      creatorUsername: r.creator_username || "",
      name: r.name,
      code: r.code,
      createdAt:
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      updatedAt:
        r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
    }));
    this.initialized = true;
  }

  private static ensureInitialized() {
    if (this.initialized) return;
    ensureDataDir();
    try {
      if (fs.existsSync(SCRIPTS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(SCRIPTS_FILE, "utf-8"));
        if (Array.isArray(parsed)) {
          this.scripts = parsed;
        }
      }
    } catch {
      this.scripts = [];
    }
    this.initialized = true;
  }

  private static persist() {
    if (isPostgresEnabled()) return;
    ensureDataDir();
    fs.writeFileSync(SCRIPTS_FILE, JSON.stringify(this.scripts, null, 2), "utf-8");
  }

  public static listForUser(user: SafeUser): SavedPineScript[] {
    this.ensureInitialized();
    const visible =
      user.role === "SUPER_ADMIN"
        ? this.scripts
        : this.scripts.filter((s) => s.userId === user.id);

    return [...visible].sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    );
  }

  public static saveForUser(
    user: SafeUser,
    params: { id?: string; name: string; code: string }
  ): SavedPineScript {
    this.ensureInitialized();
    const cleanName = params.name.trim();
    const cleanCode = params.code;

    if (!cleanName) {
      throw new Error("Script name is required.");
    }
    if (cleanName.length > 100) {
      throw new Error("Script name must be 100 characters or fewer.");
    }
    if (!cleanCode || !cleanCode.trim()) {
      throw new Error("Pine Script code cannot be empty.");
    }

    const now = new Date().toISOString();

    if (params.id) {
      const existing = this.scripts.find((s) => s.id === params.id);
      if (existing) {
        if (existing.userId !== user.id && user.role !== "SUPER_ADMIN") {
          throw new Error("Forbidden: You do not own this Pine Script.");
        }
        existing.name = cleanName;
        existing.code = cleanCode;
        existing.updatedAt = now;
        this.persist();
        runPgWrite("updatePineScript", (p) =>
          p.query(
            `UPDATE pine_scripts SET name = $1, code = $2, updated_at = $3 WHERE id = $4`,
            [cleanName, cleanCode, now, existing.id]
          )
        );
        return existing;
      }
    }

    const created: SavedPineScript = {
      id: `pine_${crypto.randomUUID()}`,
      userId: user.id,
      creatorUsername: user.username,
      name: cleanName,
      code: cleanCode,
      createdAt: now,
      updatedAt: now,
    };

    this.scripts.unshift(created);
    this.persist();
    runPgWrite("insertPineScript", (p) =>
      p.query(
        `INSERT INTO pine_scripts (id, user_id, creator_username, name, code, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          created.id,
          created.userId,
          created.creatorUsername,
          created.name,
          created.code,
          created.createdAt,
          created.updatedAt,
        ]
      )
    );

    return created;
  }

  public static deleteForUser(user: SafeUser, scriptId: string): void {
    this.ensureInitialized();
    const existing = this.scripts.find((s) => s.id === scriptId);
    if (!existing) {
      throw new Error("Script not found.");
    }
    if (existing.userId !== user.id && user.role !== "SUPER_ADMIN") {
      throw new Error("Forbidden: You do not own this Pine Script.");
    }
    this.scripts = this.scripts.filter((s) => s.id !== scriptId);
    this.persist();
    runPgWrite("deletePineScript", (p) =>
      p.query("DELETE FROM pine_scripts WHERE id = $1", [scriptId])
    );
  }
}
