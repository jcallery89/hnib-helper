import { useMemo, useState } from "preact/hooks";
import type { Dataset } from "../../io/dataset.ts";
import { type EventIndexEntry, loadEvent } from "../../io/session.ts";
import { buildRecruitingGuide, guideYears, type GuideEntry, type GuideTeam } from "../../engine/players/recruitingGuide.ts";
import { playerSummaries } from "../state/store.ts";
import { brandUrls } from "../../render/brand.ts";

interface Props {
  /** The active event (live, so unsaved-in-memory edits are reflected). */
  dataset: Dataset;
  /** Every saved event in this browser's workspace. */
  events: EventIndexEntry[];
}

// A printable recruiting guide spanning every saved event for a season: rosters
// with registration bios and event stats, one event per printed section. The
// browser's print dialog produces the PDF ("Save as PDF").
export function RecruitingGuideView({ dataset, events }: Props) {
  const years = useMemo(() => guideYears(events), [events]);
  const [year, setYear] = useState<number>(() => years[0] ?? dataset.event.year);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  const seasonEvents = events.filter((e) => e.year === year);

  // Load every event for the season; the active one comes from live state.
  const loaded = useMemo(
    () =>
      seasonEvents
        .map((e) => (e.id === dataset.event.id ? dataset : loadEvent(e.id)))
        .filter((d): d is Dataset => d !== null),
    [seasonEvents.map((e) => e.id).join("|"), dataset],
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
        })),
      ),
    [loaded],
  );

  const included = allGuide.events.filter((e) => !excluded.has(e.event.id));
  const teamCount = included.reduce((n, e) => n + e.teamCount, 0);
  const playerCount = included.reduce((n, e) => n + e.playerCount, 0);

  function toggle(id: string) {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <section>
      <div class="card premium no-print">
        <p class="section-title">Recruiting Guide</p>
        <p class="note">
          One guide covering every event saved in this browser for the season: each team's roster with
          registration bios and event stats. Sync each event from Setup (and import the registration export
          for height, weight, and school) so the guide is complete, then print it or save it as a PDF.
        </p>
        <div class="toolbar" style={{ alignItems: "center" }}>
          <label class="row">
            Season:
            <select value={year} onChange={(e) => { setYear(Number((e.target as HTMLSelectElement).value)); setExcluded(new Set()); }}>
              {years.map((y) => (
                <option value={y} key={y}>{y}</option>
              ))}
            </select>
          </label>
          <button class="btn primary" disabled={included.length === 0} onClick={() => window.print()}>
            Print or save as PDF
          </button>
          <span class="note">
            {included.length} events, {teamCount} teams, {playerCount} players. In the print dialog choose
            Save as PDF and turn off headers and footers.
          </span>
        </div>

        {allGuide.events.length === 0 ? (
          <p class="note">No saved events for {year}. Add or sync events from Setup.</p>
        ) : (
          <table class="grid">
            <thead>
              <tr>
                <th>Include</th>
                <th>Event</th>
                <th class="num">Teams</th>
                <th class="num">Players</th>
                <th class="num">With stats</th>
                <th class="num">With bios</th>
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
        <div class="guide">
          <div class="guide-cover">
            <img class="guide-logo" src={brandUrls.logoNavy} alt="Hockey Night in Boston" />
            <h1 class="guide-title">{year} Recruiting Guide</h1>
            <p class="guide-subtitle">Hockey Night in Boston Summer Festivals</p>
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
              Born: birth year. GP: games played. G: goals. A: assists. PTS: points. GAA: goals-against
              average. SV%: save percentage. Stats are event totals from the official HNIB app.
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
                <TeamBlock key={t.team.id} team={t} />
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function TeamBlock({ team }: { team: GuideTeam }) {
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
        <table class="grid guide-table">
          <thead>
            <tr>
              <th class="num">#</th>
              <th>Player</th>
              <th>Pos</th>
              <th class="num">Born</th>
              <th>Sh</th>
              <th class="num">HT</th>
              <th class="num">WT</th>
              <th>Hometown</th>
              <th>School / Club</th>
              <th class="num">GP</th>
              <th class="num">G</th>
              <th class="num">A</th>
              <th class="num">PTS</th>
            </tr>
          </thead>
          <tbody>
            {skaters.map((e) => (
              <tr key={e.player.id}>
                <BioCells entry={e} />
                <td class="num">{e.summary.gp}</td>
                <td class="num">{e.summary.goals}</td>
                <td class="num">{e.summary.assists}</td>
                <td class="num"><strong>{e.summary.points}</strong></td>
              </tr>
            ))}
          </tbody>
          {goalies.length > 0 && (
            <>
              <thead>
                <tr class="guide-subhead">
                  <th class="num">#</th>
                  <th>Goaltender</th>
                  <th>Pos</th>
                  <th class="num">Born</th>
                  <th>Ca</th>
                  <th class="num">HT</th>
                  <th class="num">WT</th>
                  <th>Hometown</th>
                  <th>School / Club</th>
                  <th class="num">GP</th>
                  <th class="num" colSpan={2}>GAA</th>
                  <th class="num">SV%</th>
                </tr>
              </thead>
              <tbody>
                {goalies.map((e) => (
                  <tr key={e.player.id}>
                    <BioCells entry={e} />
                    <td class="num">{e.summary.gp}</td>
                    <td class="num" colSpan={2}>{e.summary.gaa !== undefined ? e.summary.gaa.toFixed(2) : "-"}</td>
                    <td class="num">
                      {e.summary.savePct !== undefined ? e.summary.savePct.toFixed(3).replace(/^0/, "") : "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </>
          )}
        </table>
      )}
    </div>
  );
}

function BioCells({ entry }: { entry: GuideEntry }) {
  const p = entry.player;
  const pos = entry.summary.isGoalie ? "G" : p.position ?? "";
  return (
    <>
      <td class="num">{p.jersey ?? ""}</td>
      <td class="guide-name">{p.firstName} {p.lastName}</td>
      <td>{pos}</td>
      <td class="num">{p.birthYear ?? ""}</td>
      <td>{p.shoots ?? ""}</td>
      <td class="num">{p.heightInches !== undefined ? formatHeight(p.heightInches) : ""}</td>
      <td class="num">{p.weightLbs ?? ""}</td>
      <td>{p.hometown ?? ""}</td>
      <td>{p.school ?? ""}</td>
    </>
  );
}

function formatHeight(inches: number): string {
  return `${Math.floor(inches / 12)}'${inches % 12}"`;
}
