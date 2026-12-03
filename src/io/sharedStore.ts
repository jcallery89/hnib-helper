import type { Dataset } from "./dataset.ts";
import { listSavedEvents, loadEvent, onLocalChange, removeEvent, saveEvent } from "./session.ts";

// Shared event store: keeps every browser that knows the store passphrase in
// step, through public/hnib-store.php on the SiteGround site. localStorage
// stays the working copy (the app reads and writes it as before); this module
// uploads each local save shortly after it happens and pulls down anything
// another machine changed. Each event carries a server revision number; an
// upload based on an older revision is refused, and the newer server copy is
// taken instead, so a stale browser never overwrites another machine's work.

const PREFIX = "hnib-tournament-expert";
const KEY_KEY = `${PREFIX}/store-key`;
const REVS_KEY = `${PREFIX}/store-revs`;
const PENDING_KEY = `${PREFIX}/store-pending`;

// Built-in sample events are never shared.
const LOCAL_ONLY_IDS = new Set(["jrhigh-2025", "jrhigh-2025-demo"]);
export function isShareable(id: string): boolean {
  return !LOCAL_ONLY_IDS.has(id);
}

export type StoreState = "off" | "syncing" | "ok" | "offline" | "error";
export interface StoreStatus {
  state: StoreState;
  message: string;
  /** Time of the last completed sync (ms), if any. */
  at: number | null;
}

type Op = "put" | "delete";

interface ServerMeta {
  id: string;
  name?: string;
  year?: number;
  rev: number;
  deleted?: boolean;
}

class StoreError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "setup" | "server" | "network",
  ) {
    super(message);
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

export class SharedStore {
  private key: string | null;
  private revs: Record<string, number>;
  private pending: Record<string, Op>;
  // Ids saved again while an upload of them was in flight (re-upload after).
  private dirtyDuringFlush = new Set<string>();
  private running: Promise<void> | null = null;
  private rerun = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private status: StoreStatus;
  private statusListeners = new Set<(s: StoreStatus) => void>();
  private dataListeners = new Set<(ids: string[]) => void>();

  constructor(
    private readonly fetchFn: typeof fetch = (...a) => fetch(...a),
    private readonly baseUrl = "./hnib-store.php",
    private readonly debounceMs = 1500,
  ) {
    this.key = readJsonString(KEY_KEY);
    this.revs = readJson(REVS_KEY, {});
    this.pending = readJson(PENDING_KEY, {});
    this.status = this.key
      ? { state: "syncing", message: "Connecting to the shared store...", at: null }
      : { state: "off", message: "Not connected. Events are saved in this browser only.", at: null };
  }

  get connected(): boolean {
    return this.key !== null;
  }

  getStatus(): StoreStatus {
    return this.status;
  }

  onStatus(fn: (s: StoreStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** Called with the ids of events that changed because of another machine. */
  onData(fn: (ids: string[]) => void): () => void {
    this.dataListeners.add(fn);
    return () => this.dataListeners.delete(fn);
  }

  /** Report a local save or removal (wired to session.onLocalChange). */
  noteLocalChange(kind: "save" | "remove", id: string): void {
    if (!this.key || !isShareable(id)) return;
    this.pending[id] = kind === "save" ? "put" : "delete";
    this.dirtyDuringFlush.add(id);
    writeJson(PENDING_KEY, this.pending);
    this.schedule();
  }

  /** Check the passphrase, remember it in this browser, and sync. */
  async connect(passphrase: string): Promise<void> {
    const key = passphrase.trim();
    if (!key) throw new Error("Enter the store passphrase.");
    const r = await this.call("ping", {}, undefined, key);
    if (r.status !== 200) throw this.errorFor(r.status, r.body);
    this.key = key;
    try {
      localStorage.setItem(KEY_KEY, key);
    } catch {
      /* stays connected for this visit only */
    }
    await this.syncNow();
  }

  /** Forget the passphrase in this browser. Local events stay. */
  disconnect(): void {
    this.key = null;
    this.revs = {};
    this.pending = {};
    for (const k of [KEY_KEY, REVS_KEY, PENDING_KEY]) {
      try {
        localStorage.removeItem(k);
      } catch {
        /* noop */
      }
    }
    if (this.timer) clearTimeout(this.timer);
    this.setStatus({ state: "off", message: "Not connected. Events are saved in this browser only.", at: null });
  }

  /** Upload pending changes, then pull anything newer. Runs one at a time. */
  syncNow(): Promise<void> {
    if (!this.key) return Promise.resolve();
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.rerun = false;
          await this.runOnce();
        } while (this.rerun);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.syncNow();
    }, this.debounceMs);
  }

  private async runOnce(): Promise<void> {
    this.setStatus({ ...this.status, state: "syncing", message: "Syncing with the shared store..." });
    const changed = new Set<string>();
    const notes: string[] = [];
    try {
      await this.flush(changed, notes);
      await this.pull(changed);
      // Events that exist only here (or that the server lost) were queued by pull.
      if (Object.keys(this.pending).length > 0) await this.flush(changed, notes);
      const shared = listSavedEvents().filter((e) => isShareable(e.id)).length;
      const base = `Shared: ${shared} event${shared === 1 ? "" : "s"} up to date.`;
      this.setStatus({ state: "ok", message: notes.length ? `${base} ${notes.join(" ")}` : base, at: Date.now() });
    } catch (err) {
      const e = err instanceof StoreError ? err : new StoreError("Could not reach the shared store.", "network");
      if (e.kind === "network") {
        const n = Object.keys(this.pending).length;
        this.setStatus({
          state: "offline",
          message: n
            ? `Offline: ${n} change${n === 1 ? "" : "s"} will upload when the connection is back.`
            : "Offline: will catch up when the connection is back.",
          at: this.status.at,
        });
      } else {
        this.setStatus({ state: "error", message: e.message, at: this.status.at });
      }
    } finally {
      if (changed.size > 0) for (const fn of this.dataListeners) fn([...changed]);
    }
  }

  private async flush(changed: Set<string>, notes: string[]): Promise<void> {
    for (const [id, op] of Object.entries(this.pending)) {
      this.dirtyDuringFlush.delete(id);
      const base = this.revs[id] ?? 0;
      let r: { status: number; body: any };
      if (op === "put") {
        const ds = loadEvent(id);
        if (!ds) {
          this.clearPending(id);
          continue;
        }
        r = await this.call("put", { id, base: String(base) }, JSON.stringify(ds));
      } else {
        r = await this.call("delete", { id, base: String(base) }, "");
      }

      if (r.status === 200) {
        this.revs[id] = Number(r.body?.rev) || base + 1;
      } else if (r.status === 409) {
        // Another machine changed it first: take theirs.
        await this.adoptServer(id, Number(r.body?.rev) || 0, !!r.body?.deleted, changed);
        notes.push(`${eventLabel(id)} was changed on another machine; this browser now has that version.`);
        this.dirtyDuringFlush.delete(id);
      } else {
        throw this.errorFor(r.status, r.body);
      }
      writeJson(REVS_KEY, this.revs);
      if (!this.dirtyDuringFlush.has(id)) this.clearPending(id);
    }
  }

  private async pull(changed: Set<string>): Promise<void> {
    const r = await this.call("list", {});
    if (r.status !== 200) throw this.errorFor(r.status, r.body);
    const metas = (Array.isArray(r.body?.events) ? r.body.events : []) as ServerMeta[];
    const onServer = new Set<string>();
    const local = new Set(listSavedEvents().map((e) => e.id));
    for (const m of metas) {
      if (!m || typeof m.id !== "string") continue;
      onServer.add(m.id);
      if (this.pending[m.id]) continue; // our upload decides (and conflicts) first
      const seen = this.revs[m.id];
      // Up to date, unless this browser lost its copy (e.g. "Reset everything").
      if (seen !== undefined && seen >= m.rev && (m.deleted || local.has(m.id))) continue;
      await this.adoptServer(m.id, m.rev, !!m.deleted, changed);
    }
    // Local events the store has never seen get uploaded.
    for (const e of listSavedEvents()) {
      if (!isShareable(e.id) || onServer.has(e.id) || this.pending[e.id]) continue;
      this.pending[e.id] = "put";
    }
    writeJson(PENDING_KEY, this.pending);
    writeJson(REVS_KEY, this.revs);
  }

  private async adoptServer(id: string, rev: number, deleted: boolean, changed: Set<string>): Promise<void> {
    if (deleted) {
      if (loadEvent(id)) {
        removeEvent(id, { fromStore: true });
        changed.add(id);
      }
      this.revs[id] = rev;
      return;
    }
    const r = await this.call("get", { id });
    if (r.status === 404) {
      this.revs[id] = rev;
      return;
    }
    if (r.status !== 200 || !r.body?.data) throw this.errorFor(r.status, r.body);
    saveEvent(r.body.data as Dataset, { fromStore: true });
    this.revs[id] = Number(r.body.rev) || rev;
    changed.add(id);
  }

  private clearPending(id: string): void {
    delete this.pending[id];
    writeJson(PENDING_KEY, this.pending);
  }

  private async call(
    action: string,
    params: Record<string, string>,
    body?: string,
    keyOverride?: string,
  ): Promise<{ status: number; body: any }> {
    const qs = new URLSearchParams({ action, ...params, t: String(Date.now()) });
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}?${qs}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "X-HNIB-Key": keyOverride ?? this.key ?? "",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body,
        cache: "no-store",
      });
    } catch {
      throw new StoreError("Could not reach the shared store.", "network");
    }
    let parsed: any = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    // An HTML page instead of JSON means the store file is not on the site.
    if (parsed === null && (res.status === 200 || res.status === 404)) {
      throw new StoreError("The shared store is not on this site yet. Deploy the latest version.", "setup");
    }
    return { status: res.status, body: parsed };
  }

  private errorFor(status: number, body: any): StoreError {
    const msg = typeof body?.error === "string" ? body.error : `Shared store error (HTTP ${status}).`;
    if (status === 401) return new StoreError("Wrong passphrase. Reconnect in Setup.", "auth");
    if (status === 503 || status === 404) return new StoreError(msg, "setup");
    return new StoreError(msg, "server");
  }

  private setStatus(s: StoreStatus): void {
    this.status = s;
    for (const fn of this.statusListeners) fn(s);
  }
}

function readJsonString(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function eventLabel(id: string): string {
  return listSavedEvents().find((e) => e.id === id)?.name ?? "An event";
}

// ---- App wiring --------------------------------------------------------------

export const sharedStore = new SharedStore();

const POLL_MS = 60_000;
let started = false;

/** Wire local saves to the store and keep pulling while the tool is open. */
export function startSharedStore(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  onLocalChange((c) => sharedStore.noteLocalChange(c.kind, c.id));
  void sharedStore.syncNow();
  setInterval(() => {
    if (document.visibilityState === "visible") void sharedStore.syncNow();
  }, POLL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void sharedStore.syncNow();
  });
  window.addEventListener("online", () => void sharedStore.syncNow());
}
