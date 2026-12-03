import type { Division, HnibEvent, Player, PlayerSummary, Team } from "../types.ts";

// Recruiting guide assembly. Pure and side-effect-free: takes each event's
// teams, rosters, and stat summaries as plain data and returns the ordered
// structure the guide renders (events -> teams -> skaters and goaltenders),
// plus readiness notes so the operator can see what is missing before printing.

export interface GuideEventInput {
  event: HnibEvent;
  divisions: Division[];
  teams: Team[];
  players: Player[];
  /** Per-player stat summaries keyed by player id (GP fallback already applied). */
  summaries: ReadonlyMap<string, PlayerSummary>;
  /** First game date (ISO), so the guide can run in calendar order. */
  startDate?: string | null;
}

export interface GuideEntry {
  player: Player;
  summary: PlayerSummary;
}

export interface GuideTeam {
  team: Team;
  /** Division label, only when the event has more than one real division. */
  divisionName: string | null;
  skaters: GuideEntry[];
  goalies: GuideEntry[];
}

export interface GuideEvent {
  event: HnibEvent;
  teams: GuideTeam[];
  teamCount: number;
  playerCount: number;
  /** Players carrying registration details (weight, school, DOB, contacts...). */
  bioCount: number;
  /** Players with at least one game played or a point recorded. */
  statCount: number;
  /** Operator-facing readiness notes (shown on screen, never printed). */
  issues: string[];
}

export interface RecruitingGuide {
  events: GuideEvent[];
  teamCount: number;
  playerCount: number;
}

// Division ids the importers use when no real divisions are known.
const PLACEHOLDER_DIVISIONS = new Set(["unassigned", "all"]);

export function buildRecruitingGuide(inputs: GuideEventInput[]): RecruitingGuide {
  // Calendar order (events without dates last), then by name.
  const events = [...inputs]
    .sort(
      (a, b) =>
        (a.startDate ?? "9999").localeCompare(b.startDate ?? "9999") || a.event.name.localeCompare(b.event.name),
    )
    .map(buildEvent);
  return {
    events,
    teamCount: events.reduce((n, e) => n + e.teamCount, 0),
    playerCount: events.reduce((n, e) => n + e.playerCount, 0),
  };
}

function buildEvent(input: GuideEventInput): GuideEvent {
  const { event, divisions, teams, players, summaries } = input;

  const realDivisions = divisions.filter((d) => !PLACEHOLDER_DIVISIONS.has(d.id));
  const showDivisions = realDivisions.length > 1;
  const divOrder = new Map(divisions.map((d, i) => [d.id, i]));
  const divName = new Map(divisions.map((d) => [d.id, d.name]));

  const byTeam = new Map<string, Player[]>();
  for (const p of players) {
    const arr = byTeam.get(p.teamId) ?? [];
    arr.push(p);
    byTeam.set(p.teamId, arr);
  }

  const orderedTeams = [...teams].sort(
    (a, b) =>
      (divOrder.get(a.divisionId) ?? Number.MAX_SAFE_INTEGER) -
        (divOrder.get(b.divisionId) ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name),
  );

  const guideTeams: GuideTeam[] = orderedTeams.map((team) => {
    const entries = (byTeam.get(team.id) ?? [])
      .map((player) => ({ player, summary: summaries.get(player.id) ?? emptySummary(player) }))
      .sort(byJersey);
    return {
      team,
      divisionName:
        showDivisions && !PLACEHOLDER_DIVISIONS.has(team.divisionId) ? divName.get(team.divisionId) ?? null : null,
      skaters: entries.filter((e) => !isGoalie(e)),
      goalies: entries.filter(isGoalie),
    };
  });

  const teamIds = new Set(teams.map((t) => t.id));
  const rostered = players.filter((p) => teamIds.has(p.teamId));
  const bioCount = rostered.filter(hasBio).length;
  const statCount = rostered.filter((p) => {
    const s = summaries.get(p.id);
    return !!s && (s.gp > 0 || s.points > 0 || s.saves !== undefined);
  }).length;

  const issues: string[] = [];
  if (rostered.length === 0) {
    issues.push("No rosters yet. Sync this event from Setup to pull rosters and stats.");
  } else {
    const empty = guideTeams.filter((t) => t.skaters.length + t.goalies.length === 0);
    if (empty.length > 0) {
      issues.push(`No roster for ${empty.map((t) => t.team.name).join(", ")}.`);
    }
    if (statCount === 0) issues.push("No player stats yet. Re-sync once games are final.");
    if (bioCount === 0) {
      issues.push("No registration details yet. Import the registration file in step 2.");
    } else if (bioCount < rostered.length) {
      issues.push(`Registration details cover ${bioCount} of ${rostered.length} players.`);
    }
  }

  return {
    event,
    teams: guideTeams,
    teamCount: teams.length,
    playerCount: rostered.length,
    bioCount,
    statCount,
    issues,
  };
}

/** Distinct event years, newest first. */
export function guideYears(events: Array<{ year: number }>): number[] {
  return [...new Set(events.map((e) => e.year))].sort((a, b) => b - a);
}

function isGoalie(e: GuideEntry): boolean {
  return e.summary.isGoalie || e.player.position === "G";
}

// Registration-only fields: hnib.app already supplies height and hometown, so
// those alone do not show that the registration import reached this player.
function hasBio(p: Player): boolean {
  return (
    p.weightLbs !== undefined ||
    !!p.school ||
    !!p.dob ||
    !!p.grade ||
    !!p.nextTeam ||
    !!p.hockeyLevel ||
    (!!p.contact && Object.keys(p.contact).length > 0)
  );
}

// Jersey order (blank numbers last), then last name.
function byJersey(a: GuideEntry, b: GuideEntry): number {
  const ja = a.player.jersey ?? Number.MAX_SAFE_INTEGER;
  const jb = b.player.jersey ?? Number.MAX_SAFE_INTEGER;
  return ja - jb || a.player.lastName.localeCompare(b.player.lastName);
}

function emptySummary(p: Player): PlayerSummary {
  return { playerId: p.id, isGoalie: p.position === "G", gp: 0, goals: 0, assists: 0, points: 0, pim: 0 };
}

// ---- Spreadsheet layout ------------------------------------------------------

export type GuideCellKind = "text" | "int" | "date" | "gaa" | "savePct";

export interface GuideColumn {
  key: string;
  header: string;
  width: number;
  kind: GuideCellKind;
}

export type GuideCell = string | number | null;

const BASE_COLUMNS: GuideColumn[] = [
  { key: "division", header: "Division", width: 12, kind: "text" },
  { key: "team", header: "Team", width: 20, kind: "text" },
  { key: "jersey", header: "#", width: 5, kind: "int" },
  { key: "first", header: "First", width: 13, kind: "text" },
  { key: "last", header: "Last", width: 15, kind: "text" },
  { key: "pos", header: "Pos", width: 5, kind: "text" },
  { key: "grade", header: "Grade", width: 7, kind: "text" },
  { key: "dob", header: "DOB", width: 11, kind: "date" },
  { key: "birthYear", header: "Birth Yr", width: 8, kind: "int" },
  { key: "shoots", header: "Shoots", width: 7, kind: "text" },
  { key: "height", header: "Ht", width: 6, kind: "text" },
  { key: "weight", header: "Wt", width: 6, kind: "int" },
  { key: "hometown", header: "Hometown", width: 20, kind: "text" },
  { key: "school", header: "School (Fall)", width: 24, kind: "text" },
  { key: "nextTeam", header: "Team (Next Season)", width: 24, kind: "text" },
  { key: "level", header: "Hockey Level", width: 18, kind: "text" },
  { key: "gp", header: "GP", width: 5, kind: "int" },
  { key: "goals", header: "G", width: 5, kind: "int" },
  { key: "assists", header: "A", width: 5, kind: "int" },
  { key: "points", header: "PTS", width: 5, kind: "int" },
  { key: "gaa", header: "GAA", width: 6, kind: "gaa" },
  { key: "savePct", header: "SV%", width: 6, kind: "savePct" },
];

const CONTACT_COLUMNS: GuideColumn[] = [
  { key: "email", header: "Player Email", width: 28, kind: "text" },
  { key: "cell", header: "Player Cell", width: 15, kind: "text" },
  { key: "social", header: "Social", width: 18, kind: "text" },
  { key: "parentName", header: "Parent/Guardian", width: 22, kind: "text" },
  { key: "parentEmail", header: "Parent Email", width: 28, kind: "text" },
  { key: "parentCell", header: "Parent Cell", width: 15, kind: "text" },
];

/** Spreadsheet columns; the all-events sheet adds Event, contacts are optional. */
export function guideColumns(opts: { includeEvent: boolean; includeContacts: boolean }): GuideColumn[] {
  return [
    ...(opts.includeEvent ? [{ key: "event", header: "Event", width: 30, kind: "text" as const }] : []),
    ...BASE_COLUMNS,
    ...(opts.includeContacts ? CONTACT_COLUMNS : []),
  ];
}

/** One spreadsheet row per player, keyed by column key, in guide order. */
export function guideEventRows(ev: GuideEvent): Array<Record<string, GuideCell>> {
  const rows: Array<Record<string, GuideCell>> = [];
  for (const t of ev.teams) {
    for (const e of [...t.skaters, ...t.goalies]) {
      const p = e.player;
      const s = e.summary;
      const goalie = s.isGoalie || p.position === "G";
      const c = p.contact ?? {};
      rows.push({
        event: ev.event.name,
        division: t.divisionName,
        team: t.team.name,
        jersey: p.jersey,
        first: p.firstName,
        last: p.lastName,
        pos: goalie ? "G" : p.position ?? null,
        grade: p.grade ?? null,
        dob: p.dob ?? null,
        birthYear: p.birthYear ?? (p.dob ? Number(p.dob.slice(0, 4)) : null),
        shoots: p.shoots ?? null,
        height: p.heightInches !== undefined ? formatHeight(p.heightInches) : null,
        weight: p.weightLbs ?? null,
        hometown: p.hometown ?? null,
        school: p.school ?? null,
        nextTeam: p.nextTeam ?? null,
        level: p.hockeyLevel ?? null,
        gp: s.gp,
        goals: goalie ? null : s.goals,
        assists: goalie ? null : s.assists,
        points: goalie ? null : s.points,
        gaa: goalie ? s.gaa ?? null : null,
        savePct: goalie ? s.savePct ?? null : null,
        email: c.email ?? null,
        cell: c.cell ?? null,
        social: c.social ?? null,
        parentName: c.parentName ?? null,
        parentEmail: c.parentEmail ?? null,
        parentCell: c.parentCell ?? null,
      });
    }
  }
  return rows;
}

/** 70 -> 5'10" */
export function formatHeight(inches: number): string {
  return `${Math.floor(inches / 12)}'${inches % 12}"`;
}

/** "2010-03-14" -> "3/14/2010" */
export function formatDob(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${m}/${d}/${y}`;
}
