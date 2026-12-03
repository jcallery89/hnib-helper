import { describe, expect, it, vi } from "vitest";
import type { Dataset } from "../src/io/dataset.ts";
import { DEFAULT_POINT_SYSTEM } from "../src/engine/pointSystem.ts";
import { SharedStore } from "../src/io/sharedStore.ts";
import { listSavedEvents, loadEvent, removeEvent, saveEvent } from "../src/io/session.ts";

// Two "machines" share one fake hnib-store.php. Each machine has its own
// localStorage; the global is switched to that machine's before it acts.

function makeStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
}

const PASS = "blue-line-2026";

/** Same rules as public/hnib-store.php, in memory. */
function fakeServer() {
  const events = new Map<string, { rev: number; data: string | null; name: string; year: number; deleted?: boolean }>();
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const q = new URL(String(url), "https://site.test/tournament/").searchParams;
    const headers = init.headers as Record<string, string>;
    if (headers["X-HNIB-Key"] !== PASS) return json(401, { error: "Wrong passphrase." });
    const id = q.get("id") ?? "";
    const action = q.get("action");
    if (action === "ping") return json(200, { ok: true });
    if (action === "list") {
      return json(200, {
        events: [...events.entries()].map(([eid, e]) => ({ id: eid, name: e.name, year: e.year, rev: e.rev, ...(e.deleted ? { deleted: true } : {}) })),
      });
    }
    if (action === "get") {
      const e = events.get(id);
      if (!e || e.deleted || !e.data) return json(404, { error: "No such event." });
      return json(200, { rev: e.rev, data: JSON.parse(e.data) });
    }
    if (action === "put" || action === "delete") {
      const base = Number(q.get("base") ?? 0);
      const cur = events.get(id);
      const rev = cur?.rev ?? 0;
      if (base < rev) return json(409, { error: "Changed on another machine.", rev, deleted: !!cur?.deleted });
      if (action === "put") {
        const data = JSON.parse(String(init.body)) as Dataset;
        events.set(id, { rev: rev + 1, data: String(init.body), name: data.event.name, year: data.event.year });
      } else {
        events.set(id, { rev: rev + 1, data: null, name: cur?.name ?? id, year: cur?.year ?? 0, deleted: true });
      }
      return json(200, { rev: rev + 1 });
    }
    return json(400, { error: "Unknown action." });
  }) as typeof fetch;
  return { events, fetchFn };
}

function makeEvent(id: string, name: string, extra: Partial<Dataset> = {}): Dataset {
  return {
    event: { id, name, year: 2026, venues: [], format: "festival", hasPlayoffBracket: true, seedingRule: "jrhigh_top2_per_division", pointSystem: { ...DEFAULT_POINT_SYSTEM } },
    divisions: [],
    teams: [],
    games: [],
    ...extra,
  };
}

function machine(fetchFn: typeof fetch) {
  const storage = makeStorage();
  vi.stubGlobal("localStorage", storage);
  const store = new SharedStore(fetchFn, "./hnib-store.php", 0);
  const use = () => vi.stubGlobal("localStorage", storage);
  return {
    store,
    async run<T>(fn: () => T | Promise<T>): Promise<T> {
      use();
      return await fn();
    },
    /** A local save, as the app makes it (reported to the store). */
    async save(ds: Dataset) {
      use();
      saveEvent(ds);
      store.noteLocalChange("save", ds.event.id);
      await store.syncNow();
    },
  };
}

describe("shared store", () => {
  it("refuses a wrong passphrase and stays disconnected", async () => {
    const server = fakeServer();
    const a = machine(server.fetchFn);
    await expect(a.run(() => a.store.connect("nope"))).rejects.toThrow(/passphrase/i);
    expect(a.store.connected).toBe(false);
  });

  it("uploads local events on connect and hands them to a second machine", async () => {
    const server = fakeServer();
    const a = machine(server.fetchFn);
    await a.run(() => saveEvent(makeEvent("ev-1", "2026 Jr. High Festival")));
    await a.run(() => saveEvent(makeEvent("jrhigh-2025", "Sample"))); // never shared
    await a.run(() => a.store.connect(PASS));
    expect([...server.events.keys()]).toEqual(["ev-1"]);
    expect(a.store.getStatus().state).toBe("ok");

    const b = machine(server.fetchFn);
    const seen: string[][] = [];
    b.store.onData((ids) => seen.push(ids));
    await b.run(() => b.store.connect(PASS));
    expect(await b.run(() => loadEvent("ev-1")?.event.name)).toBe("2026 Jr. High Festival");
    expect(seen).toEqual([["ev-1"]]);
  });

  it("carries edits both ways, including registration details", async () => {
    const server = fakeServer();
    const a = machine(server.fetchFn);
    const b = machine(server.fetchFn);
    await a.run(() => a.store.connect(PASS));
    await b.run(() => b.store.connect(PASS));

    const withBio = makeEvent("ev-1", "Jr", {
      players: [{ id: "p1", eventId: "ev-1", teamId: "t", jersey: 9, firstName: "Jack", lastName: "S", weightLbs: 150 }],
    });
    await a.save(withBio);
    await b.run(() => b.store.syncNow());
    expect(await b.run(() => loadEvent("ev-1")?.players?.[0]?.weightLbs)).toBe(150);

    const edited = (await b.run(() => loadEvent("ev-1")))!;
    edited.allStarIds = ["p1"];
    await b.save(edited);
    await a.run(() => a.store.syncNow());
    expect(await a.run(() => loadEvent("ev-1")?.allStarIds)).toEqual(["p1"]);
    expect(server.events.get("ev-1")!.rev).toBe(2);
  });

  it("never lets a stale machine overwrite newer work; it takes the newer copy", async () => {
    const server = fakeServer();
    const a = machine(server.fetchFn);
    const b = machine(server.fetchFn);
    await a.run(() => a.store.connect(PASS));
    await a.save(makeEvent("ev-1", "Jr", { allStarIds: [] }));
    await b.run(() => b.store.connect(PASS)); // b has rev 1

    // a imports registration (rev 2); b, not yet synced, saves an old copy.
    await a.save(makeEvent("ev-1", "Jr", { allStarIds: ["registered"] }));
    await b.save(makeEvent("ev-1", "Jr", { allStarIds: ["stale"] }));

    expect(JSON.parse(server.events.get("ev-1")!.data!).allStarIds).toEqual(["registered"]);
    expect(await b.run(() => loadEvent("ev-1")?.allStarIds)).toEqual(["registered"]);
    expect(b.store.getStatus().message).toMatch(/changed on another machine/);
  });

  it("passes a removal to the other machines", async () => {
    const server = fakeServer();
    const a = machine(server.fetchFn);
    const b = machine(server.fetchFn);
    await a.run(() => a.store.connect(PASS));
    await a.save(makeEvent("ev-1", "Jr"));
    await b.run(() => b.store.connect(PASS));
    expect(await b.run(() => listSavedEvents().map((e) => e.id))).toEqual(["ev-1"]);

    await a.run(async () => {
      removeEvent("ev-1");
      a.store.noteLocalChange("remove", "ev-1");
      await a.store.syncNow();
    });
    await b.run(() => b.store.syncNow());
    expect(await b.run(() => listSavedEvents())).toEqual([]);
  });

  it("keeps changes queued while offline and uploads them later", async () => {
    const server = fakeServer();
    let online = true;
    const flaky = ((url: string, init?: RequestInit) =>
      online ? server.fetchFn(url, init) : Promise.reject(new TypeError("offline"))) as typeof fetch;
    const a = machine(flaky);
    await a.run(() => a.store.connect(PASS));
    online = false;
    await a.save(makeEvent("ev-1", "Jr"));
    expect(a.store.getStatus().state).toBe("offline");
    expect(server.events.size).toBe(0);
    online = true;
    await a.run(() => a.store.syncNow());
    expect(server.events.get("ev-1")?.rev).toBe(1);
    expect(a.store.getStatus().state).toBe("ok");
  });
});

describe("shared store recovery", () => {
  it("restores shared events after this browser's copy is cleared", async () => {
    const server = fakeServer();
    const a = machine(server.fetchFn);
    await a.run(() => a.store.connect(PASS));
    await a.save(makeEvent("ev-1", "Jr"));
    await a.run(() => {
      // "Reset everything" wipes local events without telling the store.
      localStorage.removeItem("hnib-tournament-expert/event/ev-1");
      localStorage.setItem("hnib-tournament-expert/events", "[]");
    });
    await a.run(() => a.store.syncNow());
    expect(await a.run(() => loadEvent("ev-1")?.event.name)).toBe("Jr");
    expect(server.events.get("ev-1")!.rev).toBe(1);
  });
});
