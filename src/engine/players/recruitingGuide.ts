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
  /** Players with a registration bio (height, weight, or school). */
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
  const events = [...inputs]
    .sort((a, b) => a.event.name.localeCompare(b.event.name))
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
      issues.push("No registration bios (height, weight, school). Import the registration export in Setup.");
    } else if (bioCount < rostered.length) {
      issues.push(`Registration bios cover ${bioCount} of ${rostered.length} players.`);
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

function hasBio(p: Player): boolean {
  return p.heightInches !== undefined || p.weightLbs !== undefined || !!p.school;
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
