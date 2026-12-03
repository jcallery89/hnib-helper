import { useEffect, useMemo, useState } from "preact/hooks";
import type { Dataset } from "../../io/dataset.ts";
import { type EventIndexEntry, downloadFile, loadEvent, saveEvent } from "../../io/session.ts";
import {
  buildRecruitingGuide,
  formatDob,
  formatHeight,
  guideYears,
  type GuideEntry,
  type GuideTeam,
  type RecruitingGuide,
} from "../../engine/players/recruitingGuide.ts";
import { playerSummaries } from "../state/store.ts";
import { brandUrls } from "../../render/brand.ts";
import { parseEventList, type EventListEntry } from "../../io/eventList.ts";
import { fullSync } from "../../io/sync.ts";
import {
  isRegistrationCsv,
  matchRegistrationEvents,
  mergeRegistration,
  registrationEventCounts,
} from "../../io/importRegistration.ts";
import { buildGuideWorkbook } from "../../io/exportGuideXlsx.ts";

interface Props {
  /** The active event (live, so in-memory edits are reflected). */
  dataset: Dataset;
  /** Every saved event in this browser's workspace. */
  events: EventIndexEntry[];
  /** Saved events changed outside the app's own update path (bulk sync/import). */
  onStorageChanged: () => void;
}

interface SyncLine {
  entry: EventListEntry;
  status: "waiting" | "syncing" | "done" | "failed";
  detail: string;
}

interface ImportLine {
  regEvent: string;
  eventName: string;
  matched: number;
  created: number;
  /** Synced roster size before the import, for "matched N of M". */
  rosterSize: number;
  problems: Array<{ text: string; items: string[] }>;
}

// The season's recruiting guide, built in three steps: sync the season's events
// from hnib.app, import the registration export (routed to each event), then
// print a PDF or download Excel. Registration data stays in this browser.
export function RecruitingGuideView({ dataset, events, onStorageChanged }: Props) {
  const years = useMemo(() => guideYears(events), [events]);
  const [year, setYear] = useState<number>(() => years[0] ?? dataset.event.year);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [includeContacts, setIncludeContacts] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState("");

  useEffect(() => {
    if (years.length > 0 && !years.includes(year)) setYear(years[0]!);
  }, [years.join(",")]);

  // ---- Step 1: bulk sync ------------------------------------------------------
  const [listText, setListText] = useState("");
  const [syncLines, setSyncLines] = useState<SyncLine[]>([]);
  const [syncing, setSyncing] = useState(false);
  const parsedList = useMemo(() => parseEventList(listText), [listText]);

  async function syncAll() {
    const entries = parsedList;
    const lines: SyncLine[] = entries.map((entry) => ({ entry, status: "waiting", detail: "" }));
    setSyncLines([...lines]);
    setSyncing(true);
    let syncedYear: number | null = null;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      lines[i] = { ...lines[i]!, status: "syncing" };
      setSyncLines([...lines]);
      try {
        // Re-sync against the saved copy so local work (and imported
        // registration details) carries forward.
        const prior = loadEvent(entry.id);
        const r = await fullSync(entry.id, prior, { eventName: entry.name ?? prior?.event.name });
        saveEvent(r.dataset);
        syncedYear ??= r.dataset.event.year;
        lines[i] = {
          entry: { ...entry, name: r.dataset.event.name },
          status: "done",
          detail: `${r.teamCount} teams, ${r.playerCount} players` + (r.warnings.length ? ` (${r.warnings.length} notes)` : ""),
        };
      } catch (err) {
        lines[i] = { ...lines[i]!, status: "failed", detail: err instanceof Error ? err.message : "Sync failed." };
      }
      setSyncLines([...lines]);
    }
    setSyncing(false);
    onStorageChanged();
    if (syncedYear !== null) setYear(syncedYear);
  }

  // ---- Step 2: registration import -------------------------------------------
  // The file stays in memory only; just the guide's fields are saved per event.
  const [regCsv, setRegCsv] = useState<string | null>(null);
  const [regFile, setRegFile] = useState("");
  const [regError, setRegError] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [importLines, setImportLines] = useState<ImportLine[]>([]);
  const regCounts = useMemo(() => (regCsv ? registrationEventCounts(regCsv) : []), [regCsv]);

  async function onRegFile(file: File | undefined) {
    setImportLines([]);
    setRegError("");
    if (!file) return;
    const text = (await file.text()).replace(/^﻿/, "");
    if (!isRegistrationCsv(text)) {
      setRegCsv(null);
      setRegError("That file does not look like an HNIB registration export (no Event Team column).");
      return;
    }
    setRegCsv(text);
    setRegFile(file.name);
    const auto = matchRegistrationEvents(
      registrationEventCounts(text).map((c) => c.event),
      events,
    );
    setMapping(Object.fromEntries([...auto].map(([k, v]) => [k, v ?? ""])));
  }

  function importRegistrations() {
    if (!regCsv) return;
    const out: ImportLine[] = [];
    for (const { event: regEvent } of regCounts) {
      const eventId = mapping[regEvent];
      if (!eventId) continue;
      const ds = loadEvent(eventId);
      if (!ds) continue;
      const rosterSize = ds.players?.length ?? 0;
      const { players, report } = mergeRegistration(ds, regCsv, regEvent);
      ds.players = players;
      saveEvent(ds);
      const problems: ImportLine["problems"] = [];
      const add = (items: string[], text: string) => {
        if (items.length) problems.push({ text, items });
      };
      add(report.unknownTeams, `${report.unknownTeams.length} registration team names match no team in this event`);
      add(report.notOnRoster, `${report.notOnRoster.length} registrants are not on their team's roster (not added)`);
      add(report.nameMismatches, `${report.nameMismatches.length} jersey numbers belong to a different name on the roster (left unchanged)`);
      add(report.unmatchedAppPlayers, `${report.unmatchedAppPlayers.length} roster players have no registration`);
      add(report.unassigned, `${report.unassigned.length} registrants have no team or jersey`);
      add(report.movedTeams, `${report.movedTeams.length} matched on a different team than registered`);
      add(report.teamMatches, `${report.teamMatches.length} team names paired by close match`);
      add(report.suspicious, `${report.suspicious.length} values looked off and were skipped`);
      out.push({ regEvent, eventName: ds.event.name, matched: report.matched, created: report.created, rosterSize, problems });
    }
    setImportLines(out);
    onStorageChanged();
  }

  // ---- Step 3: the guide --------------------------------------------------------
  const seasonEvents = events.filter((e) => e.year === year);
  const loaded = useMemo(
    () =>
      seasonEvents
        .map((e) => (e.id === dataset.event.id ? dataset : loadEvent(e.id)))
        .filter((d): d is Dataset => d !== null),
    [seasonEvents.map((e) => e.id).join("|"), dataset, events],
  );

  const allGuide = useMemo(
    () =>
      buildRecruitingGuide(
        loaded.map((d) => ({
          event: d.event,
          divisions: d.divisions,
          teams: d.teams,
          players: d.players ?? [],
          summaries: playerSummaries(d),
          startDate: d.games.reduce<string | null>(
            (min, g) => (g.slotStart && (!min || g.slotStart < min) ? g.slotStart : min),
            null,
          ),
        })),
      ),
    [loaded],
  );

  const included = allGuide.events.filter((e) => !excluded.has(e.event.id));
  const guide: RecruitingGuide = {
    events: included,
    teamCount: included.reduce((n, e) => n + e.teamCount, 0),
    playerCount: included.reduce((n, e) => n + e.playerCount, 0),
  };

  function toggle(id: string) {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function downloadExcel() {
    setExporting(true);
    setExportMsg("");
    try {
      const buf = await buildGuideWorkbook(guide, { includeContacts, title: `${year} HNIB Recruiting Guide` });
      downloadFile(
        `${year}-hnib-recruiting-guide${includeContacts ? "" : "-no-contacts"}.xlsx`,
        buf,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
    } catch (err) {
      setExportMsg(err instanceof Error ? `Excel export failed: ${err.message}` : "Excel export failed.");
    } finally {
      setExporting(false);
    }
  }

  const mappedCount = Object.values(mapping).filter(Boolean).length;

  return (
    <section>
      <div class="card premium no-print">
        <p class="section-title">Step 1. Sync the season's events</p>
        <p class="note">
          Paste the events from hnib.app (the events table, links, or IDs, one per line). Each event is
          synced in turn and saved under its own name; already-saved events are refreshed and keep their
          imported registration details.
        </p>
        <textarea
          style={{ width: "100%", height: 110 }}
          placeholder={"[2026 Jr. High Festival](https://hnib.app/events/31f4f37a-.../games/)\n..."}
          value={listText}
          onInput={(e) => setListText((e.target as HTMLTextAreaElement).value)}
        />
        <div class="toolbar" style={{ marginTop: 8, alignItems: "center" }}>
          <button class="btn primary" disabled={syncing || parsedList.length === 0} onClick={syncAll}>
            {syncing ? "Syncing..." : `Sync ${parsedList.length} event${parsedList.length === 1 ? "" : "s"}`}
          </button>
          {parsedList.some((e) => !e.name) && (
            <span class="warn">Some lines have no event title; those events will be named "HNIB Event".</span>
          )}
        </div>
        {syncLines.length > 0 && (
          <table class="grid">
            <tbody>
              {syncLines.map((l) => (
                <tr key={l.entry.id}>
                  <td>{l.entry.name ?? l.entry.id}</td>
                  <td class={l.status === "failed" ? "warn" : "note"}>
                    {l.status === "waiting" ? "Waiting" : l.status === "syncing" ? "Syncing..." : l.status === "done" ? `Synced: ${l.detail}` : `Failed: ${l.detail}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div class="card no-print">
        <p class="section-title">Step 2. Import registrations</p>
        <p class="note">
          Choose the registration export (CSV). Each registration event is matched to a synced event, and
          players are matched by team and jersey. The guide uses DOB, grade, height, weight, shot, school,
          next season's team, hockey level, and player and parent contacts. Street addresses and payment
          details are never read, and the file itself is not saved.
        </p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => onRegFile((e.target as HTMLInputElement).files?.[0])} />
        {regError && <p class="warn">{regError}</p>}
        {regCsv && (
          <>
            <p class="note">{regFile}: check each pairing, then import.</p>
            <table class="grid">
              <thead>
                <tr>
                  <th>Registration event</th>
                  <th class="num">Rows</th>
                  <th>Import into</th>
                </tr>
              </thead>
              <tbody>
                {regCounts.map(({ event, rows }) => (
                  <tr key={event}>
                    <td>{event}</td>
                    <td class="num">{rows}</td>
                    <td>
                      <select
                        value={mapping[event] ?? ""}
                        onChange={(e) => setMapping({ ...mapping, [event]: (e.target as HTMLSelectElement).value })}
                      >
                        <option value="">Skip</option>
                        {events.map((ev) => (
                          <option value={ev.id} key={ev.id}>{ev.name} ({ev.year})</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div class="toolbar" style={{ marginTop: 8 }}>
              <button class="btn primary" disabled={mappedCount === 0} onClick={importRegistrations}>
                Import into {mappedCount} event{mappedCount === 1 ? "" : "s"}
              </button>
            </div>
          </>
        )}
        {importLines.length > 0 && (
          <table class="grid">
            <thead>
              <tr>
                <th>Event</th>
                <th class="num">Matched</th>
                <th class="num">Added</th>
                <th>Review</th>
              </tr>
            </thead>
            <tbody>
              {importLines.map((l) => (
                <tr key={l.regEvent}>
                  <td>{l.eventName}</td>
                  <td class="num">
                    {l.matched}
                    {l.rosterSize > 0 && <span class="note"> of {l.rosterSize}</span>}
                  </td>
                  <td class="num">{l.created}</td>
                  <td>
                    {l.problems.length === 0 ? (
                      <span class="note">Clean</span>
                    ) : (
                      l.problems.map((p) => (
                        <details key={p.text} class="import-detail">
                          <summary class="note">{p.text}</summary>
                          <ul>
                            {p.items.map((item, i) => (
                              <li key={i}>{item}</li>
                            ))}
                          </ul>
                        </details>
                      ))
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div class="card no-print">
        <p class="section-title">Step 3. Print or download the guide</p>
        <div class="toolbar" style={{ alignItems: "center" }}>
          <label class="row">
            Season:
            <select value={year} onChange={(e) => { setYear(Number((e.target as HTMLSelectElement).value)); setExcluded(new Set()); }}>
              {years.map((y) => (
                <option value={y} key={y}>{y}</option>
              ))}
            </select>
          </label>
          <label class="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={includeContacts} onChange={(e) => setIncludeContacts((e.target as HTMLInputElement).checked)} />
            Include contact info (player and parent email, cell, social)
          </label>
        </div>
        <div class="toolbar" style={{ alignItems: "center" }}>
          <button class="btn primary" disabled={included.length === 0 || exporting} onClick={downloadExcel}>
            {exporting ? "Building Excel..." : "Download Excel"}
          </button>
          <button class="btn primary" disabled={included.length === 0} onClick={() => window.print()}>
            Print or save as PDF
          </button>
          <span class="note">
            {included.length} events, {guide.teamCount} teams, {guide.playerCount} players. For the PDF, choose
            Save as PDF and turn off headers and footers.
          </span>
        </div>
        {exportMsg && <p class="warn">{exportMsg}</p>}

        {allGuide.events.length === 0 ? (
          <p class="note">No saved events for {year}. Sync them in step 1.</p>
        ) : (
          <table class="grid">
            <thead>
              <tr>
                <th>Include</th>
                <th>Event</th>
                <th class="num">Teams</th>
                <th class="num">Players</th>
                <th class="num">With stats</th>
                <th class="num">With registration</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {allGuide.events.map((e) => (
                <tr key={e.event.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={!excluded.has(e.event.id)}
                      onChange={() => toggle(e.event.id)}
                      aria-label={`Include ${e.event.name}`}
                    />
                  </td>
                  <td>{e.event.name}</td>
                  <td class="num">{e.teamCount}</td>
                  <td class="num">{e.playerCount}</td>
                  <td class="num">{e.statCount}</td>
                  <td class="num">{e.bioCount}</td>
                  <td>
                    {e.issues.length === 0 ? (
                      <span class="note">Ready</span>
                    ) : (
                      e.issues.map((i) => <div class="warn" key={i}>{i}</div>)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {included.length > 0 && (
        <div class={`guide${includeContacts ? " with-contacts" : ""}`}>
          <div class="guide-cover">
            <img class="guide-logo" src={brandUrls.logoNavy} alt="Hockey Night in Boston" />
            <h1 class="guide-title">{year} Recruiting Guide</h1>
            <p class="guide-subtitle">Hockey Night in Boston</p>
            <table class="grid guide-contents">
              <thead>
                <tr>
                  <th>Event</th>
                  <th class="num">Teams</th>
                  <th class="num">Players</th>
                </tr>
              </thead>
              <tbody>
                {included.map((e) => (
                  <tr key={e.event.id}>
                    <td>{e.event.name}</td>
                    <td class="num">{e.teamCount}</td>
                    <td class="num">{e.playerCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p class="guide-key">
              Gr: grade. Sh: shoots (goaltenders: catches). GP: games played. G: goals. A: assists. PTS:
              points. GAA: goals-against average. SV%: save percentage. Stats are event totals from the
              official HNIB app; bios are from registration.
            </p>
            <p class="guide-key">Get Seen. Get Recruited. PlayHNIB.com</p>
          </div>

          {included.map((e) => (
            <div class="guide-event" key={e.event.id}>
              <div class="guide-event-head">
                <h2>{e.event.name}</h2>
                <span>
                  {e.event.year}
                  {e.event.venues.length > 0 ? ` | ${e.event.venues.join(", ")}` : ""} | {e.teamCount} teams
                </span>
              </div>
              {e.teams.map((t) => (
                <TeamBlock key={t.team.id} team={t} includeContacts={includeContacts} />
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

const COLS = 16;

function TeamBlock({ team, includeContacts }: { team: GuideTeam; includeContacts: boolean }) {
  const { skaters, goalies } = team;
  return (
    <div class="guide-team">
      <div class="guide-team-head">
        <span class="guide-chip" style={{ background: team.team.colorPrimary ?? "var(--hnib-royal)" }} />
        <h3>{team.team.name}</h3>
        {team.divisionName && <span class="guide-team-meta">{team.divisionName}</span>}
        {team.team.coach && <span class="guide-team-meta">Coach: {team.team.coach}</span>}
      </div>
      {skaters.length + goalies.length === 0 ? (
        <p class="note">Roster not available.</p>
      ) : (
        <div class="guide-scroll">
          <table class="grid guide-table">
            <thead>
              <HeaderRow first="Player" sh="Sh" stats={["GP", "G", "A", "PTS"]} />
            </thead>
            {skaters.map((e) => (
              <PlayerRows key={e.player.id} entry={e} includeContacts={includeContacts}>
                <td class="num">{e.summary.gp}</td>
                <td class="num">{e.summary.goals}</td>
                <td class="num">{e.summary.assists}</td>
                <td class="num"><strong>{e.summary.points}</strong></td>
              </PlayerRows>
            ))}
            {goalies.length > 0 && (
              <thead>
                <HeaderRow first="Goaltender" sh="Ca" stats={["GP", "GAA", "SV%"]} sub />
              </thead>
            )}
            {goalies.map((e) => (
              <PlayerRows key={e.player.id} entry={e} includeContacts={includeContacts}>
                <td class="num">{e.summary.gp}</td>
                <td class="num" colSpan={2}>{e.summary.gaa !== undefined ? e.summary.gaa.toFixed(2) : "-"}</td>
                <td class="num">{e.summary.savePct !== undefined ? e.summary.savePct.toFixed(3).replace(/^0/, "") : "-"}</td>
              </PlayerRows>
            ))}
          </table>
        </div>
      )}
    </div>
  );
}

function HeaderRow({ first, sh, stats, sub }: { first: string; sh: string; stats: string[]; sub?: boolean }) {
  return (
    <tr class={sub ? "guide-subhead" : undefined}>
      <th class="num">#</th>
      <th>{first}</th>
      <th>Pos</th>
      <th>Gr</th>
      <th class="num">DOB</th>
      <th>{sh}</th>
      <th class="num">HT</th>
      <th class="num">WT</th>
      <th>Hometown</th>
      <th>School (Fall)</th>
      <th>Next Season</th>
      <th>Level</th>
      {stats.map((s, i) => (
        <th class="num" key={s} colSpan={stats.length === 3 && i === 1 ? 2 : 1}>{s}</th>
      ))}
    </tr>
  );
}

function PlayerRows({ entry, includeContacts, children }: { entry: GuideEntry; includeContacts: boolean; children: preact.ComponentChildren }) {
  const p = entry.player;
  const pos = entry.summary.isGoalie ? "G" : p.position ?? "";
  const c = p.contact;
  const contactParts = includeContacts && c
    ? [
        c.email && `Email ${c.email}`,
        c.cell && `Cell ${c.cell}`,
        c.social && `Social ${c.social}`,
        (c.parentName || c.parentEmail || c.parentCell) &&
          `Parent ${[c.parentName, c.parentEmail, c.parentCell].filter(Boolean).join(", ")}`,
      ].filter(Boolean)
    : [];
  return (
    <tbody class="guide-player">
      <tr>
        <td class="num">{p.jersey ?? ""}</td>
        <td class="guide-name">{p.firstName} {p.lastName}</td>
        <td>{pos}</td>
        <td>{p.grade ?? ""}</td>
        <td class="num">{p.dob ? formatDob(p.dob) : p.birthYear ?? ""}</td>
        <td>{p.shoots ?? ""}</td>
        <td class="num">{p.heightInches !== undefined ? formatHeight(p.heightInches) : ""}</td>
        <td class="num">{p.weightLbs ?? ""}</td>
        <td>{p.hometown ?? ""}</td>
        <td>{p.school ?? ""}</td>
        <td>{p.nextTeam ?? ""}</td>
        <td>{p.hockeyLevel ?? ""}</td>
        {children}
      </tr>
      {contactParts.length > 0 && (
        <tr class="guide-contact">
          <td />
          <td colSpan={COLS - 1}>{contactParts.join("   |   ")}</td>
        </tr>
      )}
    </tbody>
  );
}
