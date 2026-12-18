import fs from "fs";
import path from "path";
import { getPool, isPostgresEnabled, runPgWrite } from "../db/postgres";

export interface UserWorkspace {
  marketMode?: "crypto" | "indian";
  watchlist?: string[];
  indianWatchlist?: string[];
  layoutId?: string;
  syncOptions?: Record<string, unknown>;
  panes?: unknown[];
  indianPanes?: unknown[];
  settings?: Record<string, unknown>;
  drawingsBySymbol?: Record<string, unknown[]>;
  favorites?: string[];
  updatedAt?: string;
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const WORKSPACES_FILE = path.join(DATA_DIR, "user_workspaces.json");

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export class UserWorkspaceService {
  private static workspaces = new Map<string, UserWorkspace>();
  private static initialized = false;

  public static async initFromPostgres(): Promise<void> {
    const pool = getPool();
    if (!isPostgresEnabled() || !pool) return;

    const res = await pool.query<{
      user_id: string;
      workspace_json: UserWorkspace;
      updated_at: Date | string;
    }>("SELECT user_id, workspace_json, updated_at FROM user_workspaces");

    this.workspaces.clear();
    for (const row of res.rows) {
      const ws = row.workspace_json && typeof row.workspace_json === "object"
        ? row.workspace_json
        : {};
      this.workspaces.set(row.user_id, {
        ...ws,
        updatedAt:
          row.updated_at instanceof Date
            ? row.updated_at.toISOString()
            : String(row.updated_at),
      });
    }
    this.initialized = true;
  }

  private static ensureInitialized() {
    if (this.initialized) return;
    ensureDataDir();
    try {
      if (fs.existsSync(WORKSPACES_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(WORKSPACES_FILE, "utf-8"));
        if (parsed && typeof parsed === "object") {
          for (const [uid, ws] of Object.entries(parsed)) {
            if (ws && typeof ws === "object") {
              this.workspaces.set(uid, ws as UserWorkspace);
            }
          }
        }
      }
    } catch {
      this.workspaces.clear();
    }
    this.initialized = true;
  }

  private static persist() {
    if (isPostgresEnabled()) return;
    ensureDataDir();
    const obj: Record<string, UserWorkspace> = {};
    for (const [uid, ws] of this.workspaces.entries()) {
      obj[uid] = ws;
    }
    fs.writeFileSync(WORKSPACES_FILE, JSON.stringify(obj, null, 2), "utf-8");
  }

  public static getForUser(userId: string): UserWorkspace {
    this.ensureInitialized();
    return this.workspaces.get(userId) || {};
  }

  public static saveForUser(
    userId: string,
    patch: Partial<UserWorkspace>
  ): UserWorkspace {
    this.ensureInitialized();
    const current = this.workspaces.get(userId) || {};
    const now = new Date().toISOString();

    const next: UserWorkspace = {
      ...current,
      ...(patch.marketMode !== undefined ? { marketMode: patch.marketMode } : {}),
      ...(patch.watchlist !== undefined ? { watchlist: patch.watchlist } : {}),
      ...(patch.indianWatchlist !== undefined
        ? { indianWatchlist: patch.indianWatchlist }
        : {}),
      ...(patch.layoutId !== undefined ? { layoutId: patch.layoutId } : {}),
      ...(patch.syncOptions !== undefined ? { syncOptions: patch.syncOptions } : {}),
      ...(patch.panes !== undefined ? { panes: patch.panes } : {}),
      ...(patch.indianPanes !== undefined ? { indianPanes: patch.indianPanes } : {}),
      ...(patch.settings !== undefined ? { settings: patch.settings } : {}),
      ...(patch.drawingsBySymbol !== undefined
        ? { drawingsBySymbol: patch.drawingsBySymbol }
        : {}),
      ...(patch.favorites !== undefined ? { favorites: patch.favorites } : {}),
      updatedAt: now,
    };

    this.workspaces.set(userId, next);
    this.persist();

    runPgWrite("upsertUserWorkspace", (p) =>
      p.query(
        `INSERT INTO user_workspaces (user_id, workspace_json, updated_at)
         VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (user_id) DO UPDATE
         SET workspace_json = EXCLUDED.workspace_json, updated_at = EXCLUDED.updated_at`,
        [userId, JSON.stringify(next), now]
      )
    );

    return next;
  }
}
