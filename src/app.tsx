import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Dataset } from "./io/dataset.ts";
import { loadSampleDataset } from "./io/sampleData.ts";
import {
  type EventIndexEntry,
  listSavedEvents,
  loadEvent,
  removeEvent,
  saveEvent,
  getActiveEventId,
  setActiveEventId,
} from "./io/session.ts";
import { fullSync } from "./io/sync.ts";
import { isShareable, sharedStore, startSharedStore, type StoreStatus } from "./io/sharedStore.ts";
import {
  BUILD_ID,
  buildLabel,
  cleanBuildParam,
  decideUpdate,
  fetchLatestBuild,
  lastAttemptedBuild,
  reloadToBuild,
} from "./io/appVersion.ts";
import { brandUrls } from "./render/brand.ts";
import { analyze } from "./ui/state/store.ts";
import { ResultsView } from "./ui/views/ResultsView.tsx";
import { StandingsView } from "./ui/views/StandingsView.tsx";
import { BracketView } from "./ui/views/BracketView.tsx";
import { ScheduleView } from "./ui/views/ScheduleView.tsx";
import { PlayersView } from "./ui/views/PlayersView.tsx";
import { StatsView } from "./ui/views/StatsView.tsx";
import { SetupView } from "./ui/views/SetupView.tsx";
import { RecruitingGuideView } from "./ui/views/RecruitingGuideView.tsx";

type TabKey = "results" | "standings" | "bracket" | "schedule" | "players" | "stats" | "guide" | "setup";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "results", label: "Results" },
  { key: "standings", label: "Standings" },
  { key: "bracket", label: "Bracket" },
  { key: "schedule", label: "Schedule" },
  { key: "players", label: "Players" },
  { key: "stats", label: "Stats" },
  { key: "guide", label: "Recruiting Guide" },
  { key: "setup", label: "Setup" },
];

// Re-sync cadence for tournament days.
const AUTO_SYNC_MS = 3 * 60 * 1000;
// How often an open tab checks the server for a newer deploy of the tool.
const UPDATE_CHECK_MS = 5 * 60 * 1000;

// Resolve which event to open: a ?event= URL pin (so a tab can be locked to one
// festival) wins, then the last active event, then the first saved one, then a
// freshly seeded sample.
function bootstrap(): { dataset: Dataset; events: EventIndexEntry[]; activeId: string } {
  const events = listSavedEvents(); // also migrates any legacy single-event store
  const search = typeof window !== "undefined" ? window.location.search : "";
  const urlId = new URLSearchParams(search).get("event");
  const candidate = (urlId && loadEvent(urlId) && urlId) || getActiveEventId() || events[0]?.id || "";
  const existing = candidate ? loadEvent(candidate) : null;
  if (existing) return { dataset: existing, events, activeId: existing.event.id };

  const sample = loadSampleDataset();
  saveEvent(sample);
  setActiveEventId(sample.event.id);
  return { dataset: sample, events: listSavedEvents(), activeId: sample.event.id };
}

const STORE_PILL: Record<StoreStatus["state"], string> = {
  off: "",
  syncing: "Syncing",
  ok: "Shared",
  offline: "Offline",
  error: "Shared data: check Setup",
};

function pinUrl(id: string): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("event", id);
    window.history.replaceState(null, "", url);
  } catch {
    /* noop */
  }
}

export function App() {
  const boot = useMemo(bootstrap, []);
  const [dataset, setDataset] = useState<Dataset>(boot.dataset);
  const [events, setEvents] = useState<EventIndexEntry[]>(boot.events);
  const [tab, setTab] = useState<TabKey>("results");
  const [asOf, setAsOf] = useState<string | null>(null);
  const [autoSync, setAutoSync] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState("");

  // Keep the URL pinned to the active event from first paint.
  useEffect(() => pinUrl(boot.activeId), [boot.activeId]);

  // Self-update after a deploy. On open, a stale cached page jumps straight to
  // the new build; in an already-open tab the operator gets a bar and picks
  // the moment (all event data is saved, so updating loses nothing).
  const [updateTo, setUpdateTo] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    async function check(atBoot: boolean) {
      const latest = await fetchLatestBuild();
      if (cancelled) return;
      const decision = decideUpdate(BUILD_ID, latest, { atBoot, attempted: lastAttemptedBuild() });
      if (decision === "reload" && latest) reloadToBuild(latest);
      else if (decision === "prompt") setUpdateTo(latest);
      else if (atBoot) cleanBuildParam();
    }
    check(true);
    const timer = setInterval(() => check(false), UPDATE_CHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") check(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const analysis = useMemo(() => analyze(dataset, asOf), [dataset, asOf]);

  // Apply a mutation against a fresh clone, persist, and re-render.
  function update(mutate: (draft: Dataset) => void) {
    setDataset((prev) => {
      const next = structuredClone(prev);
      mutate(next);
      saveEvent(next);
      return next;
    });
  }

  // Replace the active event (used by sync/import). Saves, switches to it, and
  // refreshes the switcher list.
  function replace(next: Dataset) {
    saveEvent(next);
    setActiveEventId(next.event.id);
    pinUrl(next.event.id);
    setEvents(listSavedEvents());
    setDataset(next);
  }

  // Bulk sync and registration import write saved events directly; pick up the
  // new event list and, if the active event changed, its fresh copy.
  function refreshFromStorage() {
    const list = listSavedEvents();
    setEvents(list);
    const fresh = loadEvent(datasetRef.current.event.id);
    if (fresh) {
      setDataset(fresh);
      return;
    }
    // The open event was removed on another machine: move to another one.
    const next = list.find((e) => isShareable(e.id)) ?? list[0];
    if (next) switchEvent(next.id);
  }

  // Shared store: upload local saves, pull other machines' changes.
  const [storeStatus, setStoreStatus] = useState<StoreStatus>(sharedStore.getStatus());
  const refreshRef = useRef(refreshFromStorage);
  refreshRef.current = refreshFromStorage;
  useEffect(() => {
    startSharedStore();
    const offStatus = sharedStore.onStatus(setStoreStatus);
    const offData = sharedStore.onData(() => refreshRef.current());
    return () => {
      offStatus();
      offData();
    };
  }, []);

  function switchEvent(id: string) {
    const ds = loadEvent(id);
    if (!ds) return;
    setActiveEventId(id);
    pinUrl(id);
    setAsOf(null);
    setAutoSync(false);
    setDataset(ds);
  }

  function removeCurrent() {
    const id = dataset.event.id;
    removeEvent(id);
    const remaining = listSavedEvents();
    setEvents(remaining);
    if (remaining[0]) {
      switchEvent(remaining[0].id);
    } else {
      const sample = loadSampleDataset();
      replace(sample);
    }
  }

  // Sync is available once the loaded event came from an hnib.app sync (its id
  // is the API event UUID, set by the Sync button). Re-syncs in place, keeping
  // all local work; a failed pass keeps current data and reports quietly.
  const datasetRef = useRef(dataset);
  datasetRef.current = dataset;
  const syncingRef = useRef(false);
  const canAutoSync = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(dataset.event.id);

  async function runSync() {
    if (!canAutoSync || syncingRef.current) return;
    const eventId = datasetRef.current.event.id;
    syncingRef.current = true;
    setSyncing(true);
    setSyncStatus("Syncing...");
    try {
      const r = await fullSync(eventId, datasetRef.current);
      // Discard if the operator switched events while this was in flight.
      if (datasetRef.current.event.id === eventId) {
        replace(r.dataset);
        setSyncStatus(`Last synced ${new Date().toLocaleTimeString()} - ${r.playerCount} players`);
      }
    } catch {
      setSyncStatus(`Sync failed ${new Date().toLocaleTimeString()} - kept current data`);
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }

  // Keep the timer calling the latest runSync without restarting on every render.
  const runRef = useRef(runSync);
  runRef.current = runSync;

  useEffect(() => {
    if (!autoSync || !canAutoSync) return;
    runRef.current();
    const timer = setInterval(() => runRef.current(), AUTO_SYNC_MS);
    return () => clearInterval(timer);
  }, [autoSync, canAutoSync, dataset.event.id]);

  return (
    <div class="app">
      <div class="gradient-bar no-print" />
      <header class="masthead no-print">
        <div class="row" style={{ gap: 14 }}>
          <img class="masthead-logo" src={brandUrls.logoNavy} alt="HNIB" />
          <h1>{dataset.event.name}</h1>
        </div>
        <div class="row" style={{ gap: 10 }}>
          {events.length >= 1 && (
            <select
              aria-label="Active event"
              value={dataset.event.id}
              onChange={(e) => {
                const v = (e.target as HTMLSelectElement).value;
                if (v === "__add__") setTab("setup");
                else switchEvent(v);
              }}
            >
              {events.map((ev) => (
                <option value={ev.id} key={ev.id}>
                  {ev.name} ({ev.year})
                </option>
              ))}
              <option value="__add__">+ Add or sync an event...</option>
            </select>
          )}
          {storeStatus.state !== "off" && (
            <button
              class={`store-pill ${storeStatus.state}`}
              title={storeStatus.message}
              onClick={() => setTab("setup")}
            >
              {STORE_PILL[storeStatus.state]}
            </button>
          )}
          <span class="meta">HNIB Tournament Expert</span>
        </div>
      </header>

      {updateTo && (
        <div class="update-bar no-print">
          <span>A new version of the tool is ready. Your events and results are saved.</span>
          <button class="btn primary" onClick={() => reloadToBuild(updateTo)}>
            Update now
          </button>
        </div>
      )}

      <nav class="tabs no-print">
        {TABS.map((t) => (
          <button
            key={t.key}
            class={`tab ${tab === t.key ? "active" : ""}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <div class="card no-print">
        <div class="row" style={{ justifyContent: "space-between" }}>
          <div class="row">
            <span class="section-title" style={{ margin: 0 }}>Results as of</span>
            <input
              type="datetime-local"
              value={asOf ? asOf.slice(0, 16) : ""}
              onInput={(e) => {
                const v = (e.target as HTMLInputElement).value;
                setAsOf(v ? (v.length === 16 ? `${v}:00` : v) : null);
              }}
            />
            {asOf ? (
              <button class="btn" onClick={() => setAsOf(null)}>
                Show all results
              </button>
            ) : (
              <span class="note">showing all entered results</span>
            )}
          </div>
          <div class="row">
            {canAutoSync && (
              <>
                <button class="btn" disabled={syncing} onClick={() => runSync()}>
                  {syncing ? "Syncing..." : "Sync now"}
                </button>
                <label class="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={autoSync}
                    onChange={(e) => setAutoSync((e.target as HTMLInputElement).checked)}
                  />
                  Auto-sync (3 min)
                </label>
              </>
            )}
            {!canAutoSync && (
              <span class="note">Sync this event from Setup to enable live sync</span>
            )}
            {syncStatus && <span class="note">{syncStatus}</span>}
            <span class="note">
              {analysis.resultsEntered} of {analysis.totalRoundRobin} round-robin games counted
            </span>
          </div>
        </div>
        {asOf && (
          <p class="note">
            Standings, tiebreakers, and the playoff field reflect only games played by {asOf.replace("T", " ").slice(0, 16)}.
          </p>
        )}
      </div>

      {tab === "results" && <ResultsView dataset={dataset} analysis={analysis} update={update} />}
      {tab === "standings" && <StandingsView dataset={dataset} analysis={analysis} />}
      {tab === "bracket" && <BracketView dataset={dataset} analysis={analysis} update={update} />}
      {tab === "schedule" && <ScheduleView dataset={dataset} />}
      {tab === "players" && <PlayersView dataset={dataset} update={update} />}
      {tab === "stats" && <StatsView dataset={dataset} update={update} />}
      {tab === "guide" && (
        <RecruitingGuideView dataset={dataset} events={events} onStorageChanged={refreshFromStorage} />
      )}
      {tab === "setup" && (
        <SetupView dataset={dataset} replace={replace} removeCurrent={removeCurrent} eventCount={events.length} />
      )}

      <footer class="foot no-print">
        Get Seen. Get Recruited. PlayHNIB.com. - @hockey.night
        {buildLabel(BUILD_ID) && <span class="build-stamp">Version: {buildLabel(BUILD_ID)}</span>}
      </footer>
    </div>
  );
}
