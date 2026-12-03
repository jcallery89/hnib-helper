import type { Dataset } from "./dataset.ts";
import type { Player, PlayerContact } from "../engine/types.ts";
import { normalize, parseCsv, parseHeight, parsePosition, parseShoots } from "./importPlayers.ts";

// HNIB registration exports cover every event in one file and carry heavy PII.
// This importer reads ONLY the columns named below: hockey bio fields plus the
// player and parent contact details the recruiting guide lists for coaches.
// Street address, ZIP, payment, balances, notes, and referral columns are never
// read. The dataset lives only in the browser (and in files the operator
// exports); registration files and exports must never be committed (the repo is
// public; .gitignore blocks *.csv and *.xlsx).
const SAFE_COLS = {
  event: ["event"],
  team: ["eventteam"],
  jersey: ["#", "jersey", "number"],
  position: ["pos", "position"],
  first: ["firstname", "first"],
  last: ["lastname", "last"],
  school: ["school(fall)", "schoolfall", "school"],
  city: ["city"],
  state: ["st", "state"],
  shoots: ["shoots", "shot"],
  height: ["ht", "height"],
  weight: ["wt", "weight"],
  // Only the YEAR is read from DOB; the full date of birth is never stored.
  dob: ["dob", "dateofbirth"],
  birthYear: ["birthyear", "yob", "by"],
  // Recruiting guide extras.
  grade: ["yr", "grade"],
  nextTeam: ["team(nextseason)", "teamnextseason", "nextseasonteam", "nextteam"],
  level: ["hockeylevel", "level"],
  email: ["playeremail", "email"],
  cell: ["playercell", "cell"],
  social: ["social", "instagram"],
  pgName: ["p/gname", "pgname", "parentname", "parent/guardian", "parentguardian"],
  pgEmail: ["pgemail", "p/gemail", "parentemail"],
  pgCell: ["pgcell", "p/gcell", "parentcell"],
} as const;

type SafeCol = keyof typeof SAFE_COLS;

export interface RegistrationReport {
  matched: number; // enriched an existing (synced) player
  created: number; // registration row with no app counterpart
  nameMismatches: string[]; // same team+jersey, different last name - review these
  unassigned: string[]; // registration rows with no team or no jersey
  unknownTeams: string[]; // registration team names not found in this event
  unmatchedAppPlayers: string[]; // app roster spots with no registration row
  notOnRoster: string[]; // registrants missing from their team's synced roster
  movedTeams: string[]; // matched by name on a different team than registered
  teamMatches: string[]; // registration team names paired by close match, not exact
  suspicious: string[]; // values that failed a sanity check (e.g. numeric hometown)
  warnings: string[];
}

export interface RegistrationResult {
  players: Player[];
  report: RegistrationReport;
}

/** True when the CSV looks like an HNIB registration export (has Event Team). */
export function isRegistrationCsv(csv: string): boolean {
  const table = parseCsv(csv);
  if (table.length < 1) return false;
  return findCol(table[0], SAFE_COLS.team) >= 0;
}

/** Each distinct Event column value with its row count, most rows first. */
export function registrationEventCounts(csv: string): Array<{ event: string; rows: number }> {
  const table = parseCsv(csv);
  if (table.length < 2) return [];
  const idx = findCol(table[0], SAFE_COLS.event);
  if (idx < 0) return [];
  const seen = new Map<string, number>();
  for (let r = 1; r < table.length; r++) {
    const v = (table[r][idx] ?? "").trim();
    if (v) seen.set(v, (seen.get(v) ?? 0) + 1);
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([event, rows]) => ({ event, rows }));
}

/** Distinct Event column values in a registration CSV, for the event picker. */
export function listRegistrationEvents(csv: string): string[] {
  const table = parseCsv(csv);
  if (table.length < 2) return [];
  const idx = findCol(table[0], SAFE_COLS.event);
  if (idx < 0) return [];
  const seen = new Map<string, number>();
  for (let r = 1; r < table.length; r++) {
    const v = (table[r][idx] ?? "").trim();
    if (v) seen.set(v, (seen.get(v) ?? 0) + 1);
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([v]) => v);
}

/**
 * Merge one event's registration rows into the dataset's players.
 *
 * Matching is by NAME first, since jersey numbers and team spellings often
 * differ between registration and the event roster:
 *   1. the team is found by exact name, else by a close unique match
 *      ("Boston Jr. Eagles" and "Boston Jr Eagles Hockey" pair up);
 *   2. on that team, the player with the same last name (first name or jersey
 *      agreeing), else a same-first-name jersey holder whose last name is a
 *      near miss (a typo);
 *   3. anywhere in the event, a unique exact first + last name.
 * A row that lands on a jersey already held by a DIFFERENT name is flagged and
 * left untouched. Matched players keep their app identity (id, team, jersey -
 * so game-log fetches keep working) and gain the registration bio. A row with
 * no match becomes a new player only when its team has no synced roster yet;
 * otherwise it is reported as not on the roster.
 */
export function mergeRegistration(
  dataset: Dataset,
  csv: string,
  eventFilter?: string,
): RegistrationResult {
  const report: RegistrationReport = {
    matched: 0,
    created: 0,
    nameMismatches: [],
    unassigned: [],
    unknownTeams: [],
    unmatchedAppPlayers: [],
    notOnRoster: [],
    movedTeams: [],
    teamMatches: [],
    suspicious: [],
    warnings: [],
  };

  const table = parseCsv(csv);
  if (table.length < 2) {
    report.warnings.push("CSV has no data rows.");
    return { players: dataset.players ?? [], report };
  }
  const header = table[0];
  const col: Record<SafeCol, number> = Object.fromEntries(
    (Object.keys(SAFE_COLS) as SafeCol[]).map((k) => [k, findCol(header, SAFE_COLS[k])]),
  ) as Record<SafeCol, number>;
  // The Event column is optional: a single-event export omits it (all rows are
  // one event). When it is present and a filter is given, only those rows merge.
  for (const required of ["team", "jersey", "last"] as const) {
    if (col[required] < 0) {
      report.warnings.push(`Registration CSV is missing the ${required === "team" ? "Event Team" : required} column.`);
      return { players: dataset.players ?? [], report };
    }
  }
  const doFilter = col.event >= 0 && !!eventFilter && eventFilter.trim() !== "";

  const players = (dataset.players ?? []).map((p) => ({ ...p }));
  const appPlayers = players.slice(); // the synced roster, before any rows are added
  const preexistingIds = new Set(appPlayers.map((p) => p.id));
  const rosteredTeams = new Set(appPlayers.map((p) => p.teamId));
  const byTeamJersey = new Map(
    players.filter((p) => p.jersey !== null).map((p) => [`${p.teamId}#${p.jersey}`, p]),
  );
  const claimed = new Set<string>();
  const unknownTeams = new Set<string>();
  const teamResolver = makeTeamResolver(dataset.teams);
  const cell = (row: string[], k: SafeCol) => (col[k] >= 0 ? (row[col[k]] ?? "").trim() : "");

  for (let r = 1; r < table.length; r++) {
    const row = table[r];
    if (doFilter && cell(row, "event") !== eventFilter) continue;

    const first = cell(row, "first");
    const last = cell(row, "last");
    const teamName = cell(row, "team");
    const jersey = parseJersey(cell(row, "jersey"));
    const fullName = `${first} ${last}`.trim() || `row ${r + 1}`;

    const resolved = teamName ? teamResolver(teamName) : null;
    const team = resolved?.team ?? null;
    if (resolved && resolved.fuzzy) report.teamMatches.push(`"${teamName}" read as ${team!.name}`);

    const existing = findAppPlayer(appPlayers, preexistingIds, claimed, byTeamJersey, team, first, last, jersey);
    const { fields, suspect } = cleanBio((k) => cell(row, k), dataset.event.year);

    if (existing) {
      const where = `${teamNameOf(dataset, existing.teamId)} #${existing.jersey ?? jersey ?? "?"} ${fullName}`.trim();
      // Only valid registration fields overwrite; anything missing or flagged
      // falls back to the value the hnib.app (Tourno) sync already provided.
      Object.assign(existing, fields);
      for (const s of suspect) {
        const had = (existing as unknown as Record<string, unknown>)[s.key] != null && !(s.key in fields);
        report.suspicious.push(`${where}: ${s.label} "${s.raw}" looks off; ${had ? "kept the synced value" : "left blank"}.`);
      }
      if (!existing.firstName && first) existing.firstName = first;
      if (!existing.lastName && last) existing.lastName = last;
      if (existing.jersey === null && jersey !== null && !byTeamJersey.has(`${existing.teamId}#${jersey}`)) {
        existing.jersey = jersey;
        byTeamJersey.set(`${existing.teamId}#${jersey}`, existing);
      }
      if (teamName && existing.teamId !== team?.id) {
        report.movedTeams.push(`${fullName}: registered with ${teamName}, on the ${teamNameOf(dataset, existing.teamId)} roster.`);
      }
      claimed.add(existing.id);
      report.matched++;
      continue;
    }

    if (!teamName) {
      report.unassigned.push(fullName);
      continue;
    }
    if (!team) {
      unknownTeams.add(teamName);
      continue;
    }
    if (jersey === null) {
      report.unassigned.push(fullName);
      continue;
    }
    const holder = byTeamJersey.get(`${team.id}#${jersey}`);
    if (holder) {
      // Same team + jersey, different person: flag it, never overwrite.
      report.nameMismatches.push(
        `${team.name} #${jersey}: registration says ${fullName}, app roster says ${holder.firstName} ${holder.lastName}.`,
      );
      continue;
    }
    if (rosteredTeams.has(team.id)) {
      // The team's real roster is synced and this registrant is not on it, so
      // they most likely did not play. Report rather than add a phantom player.
      report.notOnRoster.push(`${team.name} #${jersey} ${fullName}`);
      continue;
    }
    const created: Player = {
      id: `p-${team.id}-${jersey}`,
      eventId: dataset.event.id,
      teamId: team.id,
      jersey,
      firstName: first,
      lastName: last,
      ...fields,
    };
    players.push(created);
    byTeamJersey.set(`${team.id}#${jersey}`, created);
    const where = `${team.name} #${jersey} ${fullName}`.trim();
    for (const s of suspect) {
      report.suspicious.push(`${where}: ${s.label} "${s.raw}" looks off; left blank (no synced data to fall back on).`);
    }
    report.created++;
  }

  report.unknownTeams = [...unknownTeams];
  report.teamMatches = [...new Set(report.teamMatches)];
  // App roster spots that no registration row claimed - worth a human look.
  report.unmatchedAppPlayers = players
    .filter((p) => preexistingIds.has(p.id) && !claimed.has(p.id))
    .map((p) => `${teamNameOf(dataset, p.teamId)} #${p.jersey ?? "?"} ${p.firstName} ${p.lastName}`.trim());

  return { players, report };
}

function teamNameOf(dataset: Dataset, teamId: string): string {
  return dataset.teams.find((t) => t.id === teamId)?.name ?? teamId;
}

interface SuspectField {
  key: keyof Player;
  label: string;
  raw: string;
}

/**
 * Parse and sanity-check the bio fields. Only values that pass land in
 * `fields` (so callers can fall back to synced data for the rest); values that
 * parsed but look wrong are returned in `suspect` for the match report.
 * Common culprit: a registration row with the City/ZIP columns swapped, which
 * yields a numeric hometown.
 */
function cleanBio(
  get: (k: SafeCol) => string,
  eventYear: number,
): { fields: Partial<Player>; suspect: SuspectField[] } {
  const fields: Partial<Player> = {};
  const suspect: SuspectField[] = [];

  const pos = parsePosition(get("position"));
  if (pos) fields.position = pos;

  const shoots = parseShoots(get("shoots"));
  if (shoots) fields.shoots = shoots;

  // Birth year (the age-group differentiator). Prefer an explicit BirthYear
  // column, otherwise take the year out of the DOB.
  const rawBy = get("birthYear") || get("dob");
  const by = birthYearFrom(get("birthYear")) ?? birthYearFrom(get("dob"));
  if (by !== undefined) {
    if (by >= eventYear - 25 && by <= eventYear - 6) fields.birthYear = by;
    else suspect.push({ key: "birthYear", label: "birth year", raw: rawBy });
  }

  const rawHt = get("height");
  const ht = parseHeight(rawHt);
  if (ht !== undefined) {
    if (ht >= 48 && ht <= 84) fields.heightInches = ht;
    else suspect.push({ key: "heightInches", label: "height", raw: rawHt });
  }

  const rawWt = get("weight");
  const wt = parseIntOr(rawWt);
  if (wt !== undefined) {
    if (wt >= 50 && wt <= 350) fields.weightLbs = wt;
    else suspect.push({ key: "weightLbs", label: "weight", raw: rawWt });
  }

  const city = get("city");
  const hometown = joinHometown(city, get("state"));
  if (hometown) {
    // A real city has at least one letter; an all-digit "city" means the ZIP
    // and City columns are swapped in the source row.
    if (/[a-z]/i.test(city)) fields.hometown = hometown;
    else suspect.push({ key: "hometown", label: "hometown", raw: hometown });
  }

  const school = cleanSchool(get("school"));
  if (school) fields.school = school;

  const rawDob = get("dob");
  const dob = parseDob(rawDob);
  if (dob) {
    const y = Number(dob.slice(0, 4));
    if (y >= eventYear - 25 && y <= eventYear - 6) fields.dob = dob;
    else suspect.push({ key: "dob", label: "date of birth", raw: rawDob });
  }

  const grade = cleanGrade(get("grade"));
  if (grade) fields.grade = grade;
  const nextTeam = cleanSchool(get("nextTeam"));
  if (nextTeam) fields.nextTeam = nextTeam;
  const level = cleanSchool(get("level"));
  if (level) fields.hockeyLevel = level;

  const contact: PlayerContact = {};
  const email = cleanEmail(get("email"));
  if (email) contact.email = email;
  else if (get("email")) suspect.push({ key: "contact", label: "player email", raw: get("email") });
  const cell = cleanPhone(get("cell"));
  if (cell) contact.cell = cell;
  const social = cleanSocial(get("social"));
  if (social) contact.social = social;
  const pgName = get("pgName");
  if (pgName) contact.parentName = pgName;
  const pgEmail = cleanEmail(get("pgEmail"));
  if (pgEmail) contact.parentEmail = pgEmail;
  else if (get("pgEmail")) suspect.push({ key: "contact", label: "parent email", raw: get("pgEmail") });
  const pgCell = cleanPhone(get("pgCell"));
  if (pgCell) contact.parentCell = pgCell;
  if (Object.keys(contact).length > 0) fields.contact = contact;

  return { fields, suspect };
}

/** "3/14/10", "03/14/2010", or "2010-03-14" -> "2010-03-14"; undefined if not a real date. */
export function parseDob(s: string): string | undefined {
  const t = (s ?? "").trim();
  let y: number, m: number, d: number;
  const iso = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  const us = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (us) {
    m = Number(us[1]);
    d = Number(us[2]);
    y = Number(us[3]);
    if (us[3].length === 2) y = y <= 30 ? 2000 + y : 1900 + y;
  } else return undefined;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 10-digit US numbers as (617) 555-0123; anything else kept as typed. */
export function cleanPhone(s: string): string | undefined {
  const t = (s ?? "").trim();
  if (!t) return undefined;
  let digits = t.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length === 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  return t;
}

function cleanEmail(s: string): string | undefined {
  const t = (s ?? "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t : undefined;
}

/** A bare handle gets a leading @ ("jsmith" -> "@jsmith"); URLs and anything else stay as typed. */
export function cleanSocial(s: string): string | undefined {
  const t = (s ?? "").trim();
  if (!t || /^(n\/?a|none|no|-)$/i.test(t)) return undefined;
  const handle = t.match(/^@?([A-Za-z0-9_.]{1,30})$/);
  return handle ? `@${handle[1]}` : t;
}

function cleanGrade(s: string): string | undefined {
  const t = (s ?? "").trim();
  if (!t) return undefined;
  return /^(fr|so|jr|sr|pg)$/i.test(t) ? t.toUpperCase() : t;
}

// ---- Routing a multi-event registration file to synced events ---------------

// Words that say nothing about WHICH event a name means.
const EVENT_STOPWORDS = new Set(["annual", "festival", "tournament", "showcase", "event", "the", "of", "and", "hnib"]);

function eventTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t && !EVENT_STOPWORDS.has(t) && !/^\d+(st|nd|rd|th)?$/.test(t));
}

/**
 * Pair each registration "Event" value (e.g. "Girls Major 2026") with a saved
 * event (e.g. "32nd Annual Girls Major Showcase"). A pairing needs every
 * meaningful word of the registration value to appear in the event name (so
 * "Girls NE" fits "Girls MA/NE Festival" but never "Boys MA/NNE") and, when the
 * value carries a year, the same year. Ambiguous or unmatched values (e.g.
 * "CANCELLED") map to null for the operator to set or skip.
 */
export function matchRegistrationEvents(
  regEvents: string[],
  events: Array<{ id: string; name: string; year: number }>,
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const reg of regEvents) {
    const rt = eventTokens(reg);
    const yearMatch = reg.match(/\b(19|20)\d{2}\b/);
    let best: { id: string; score: number } | null = null;
    let tie = false;
    if (rt.length > 0) {
      for (const ev of events) {
        if (yearMatch && Number(yearMatch[0]) !== ev.year) continue;
        const et = new Set(eventTokens(ev.name));
        if (!rt.every((t) => et.has(t))) continue;
        const score = rt.length / new Set([...rt, ...et]).size;
        if (!best || score > best.score) {
          best = { id: ev.id, score };
          tie = false;
        } else if (score === best.score) tie = true;
      }
    }
    out.set(reg, best && !tie ? best.id : null);
  }
  return out;
}

// Extract a 4-digit birth year from a DOB string ("11/30/2009", "2/6/08"),
// a bare year ("2009"), or a 2-digit year. Only the year is returned.
function birthYearFrom(s: string): number | undefined {
  const t = (s ?? "").trim();
  if (!t) return undefined;
  const four = t.match(/\b(19|20)\d{2}\b/);
  if (four) return Number(four[0]);
  // Fall back to a trailing 2-digit year, e.g. "2/6/08".
  const two = t.match(/(\d{1,2})\D*$/);
  if (two) {
    const yy = Number(two[1]);
    if (yy >= 0 && yy <= 99) return yy <= 30 ? 2000 + yy : 1900 + yy;
  }
  return undefined;
}

function joinHometown(city: string, state: string): string | undefined {
  if (!city) return undefined;
  return state ? `${city}, ${state}` : city;
}

function cleanSchool(s: string): string | undefined {
  if (!s || /^(undecided|tbd|n\/?a|none)$/i.test(s)) return undefined;
  return s;
}

function parseJersey(s: string): number | null {
  const digits = s.replace(/[^\d]/g, "");
  return digits === "" ? null : Number(digits);
}

function parseIntOr(s: string): number | undefined {
  const n = Number(s.replace(/[^\d]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function findCol(header: string[], synonyms: readonly string[]): number {
  const normed = header.map(normalize);
  for (const syn of synonyms) {
    const i = normed.indexOf(normalize(syn));
    if (i >= 0) return i;
  }
  return -1;
}

// ---- Matching helpers ----------------------------------------------------------

/** Letters only, lowercased, accents removed: "O'Brien-Smith" -> "obriensmith". */
export function nameKey(s: string): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

const TEAM_STOPWORDS = new Set(["the", "hockey", "club", "team", "ice"]);

function teamTokens(name: string): string[] {
  return (name ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    // Coach initials in brackets ("Coastal (D.C.)") are not part of the name.
    .replace(/\([^)]*\)/g, " ")
    .replace(/&/g, " and ")
    .replace(/['\u2019]/g, "") // O'Brien -> obrien, St. Mary's -> marys
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .map((t) => (t === "junior" ? "jr" : t === "saint" ? "st" : t))
    .filter((t) => t && !TEAM_STOPWORDS.has(t));
}

/**
 * Pair a registration team name with an event team: exact (ignoring case,
 * spacing, and punctuation) first, else the one team whose words contain, or
 * are contained by, the registration name's words. Ambiguous -> no match.
 */
export function makeTeamResolver<T extends { name: string; coach?: string }>(
  teams: readonly T[],
): (name: string) => { team: T; fuzzy: boolean } | null {
  const keyed = teams.map((team) => ({
    team,
    tokens: teamTokens(team.name),
    coaches: coachSurnames(team.coach),
  }));
  const cache = new Map<string, { team: T; fuzzy: boolean } | null>();
  return (name) => {
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    const tokens = teamTokens(name);
    const joined = tokens.join("");
    let out: { team: T; fuzzy: boolean } | null = null;
    const exact = keyed.filter((k) => k.tokens.join("") === joined && joined !== "");
    if (exact.length === 1) out = { team: exact[0]!.team, fuzzy: false };
    else if (tokens.length > 0) {
      const set = new Set(tokens);
      // Registration labels often add the coach ("LAVALLEE-BLACK" for team
      // "Black"). Score each team: words shared with its name, plus a strong
      // bonus when the label also names that team's coach (from hnib.app), so
      // "GREEN-GOLD" goes to Coach Green's Gold team, not the Green team. A
      // label naming only the coach ("GOOGINS") still finds the team. Ties
      // ("Atlantic" vs "Mid-Atlantic" for "Mid-Atlantic" resolve by more shared
      // words) that remain level are no match.
      const scored = keyed
        .map((k) => {
          const kset = new Set(k.tokens);
          const nameFits =
            k.tokens.length > 0 && (tokens.every((t) => kset.has(t)) || k.tokens.every((t) => set.has(t)));
          const coachNamed = k.coaches.some((c) => set.has(c));
          const shared = k.tokens.filter((t) => set.has(t)).length;
          const score = (nameFits ? shared : 0) + (coachNamed ? (nameFits ? 10 : 5) : 0);
          return { k, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score);
      if (scored.length === 1 || (scored.length > 1 && scored[0]!.score > scored[1]!.score)) {
        out = { team: scored[0]!.k.team, fuzzy: true };
      }
    }
    cache.set(name, out);
    return out;
  };
}

/**
 * Coach surnames from the hnib.app coach field, e.g.
 * "Chris Googins (Pembroke HS)" -> ["googins"]; "A. Smith / B. Jones" -> ["smith", "jones"].
 */
export function coachSurnames(coach: string | undefined): string[] {
  if (!coach) return [];
  return coach
    .replace(/\([^)]*\)/g, " ")
    .split(/\/|&|,|;|\band\b/i)
    .map((part) => {
      const words = teamTokens(part).filter((w) => !/^(jr|sr|ii|iii|iv)$/.test(w));
      return words.length >= 2 ? words[words.length - 1]! : "";
    })
    .filter((w) => w.length >= 2);
}

function firstNamesAgree(a: string, b: string): boolean {
  if (!a || !b) return true;
  return a === b || a.startsWith(b) || b.startsWith(a) || a[0] === b[0];
}

/** Levenshtein distance, capped early; only used on short surnames. */
function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

function findAppPlayer(
  appPlayers: Player[],
  appIds: ReadonlySet<string>,
  claimed: ReadonlySet<string>,
  byTeamJersey: ReadonlyMap<string, Player>,
  team: { id: string } | null,
  first: string,
  last: string,
  jersey: number | null,
): Player | null {
  const fk = nameKey(first);
  const lk = nameKey(last);
  // Only synced roster players are candidates, never rows created by this import.
  const open = (p: Player) => !claimed.has(p.id) && appIds.has(p.id);

  if (team) {
    const onTeam = appPlayers.filter((p) => p.teamId === team.id && !claimed.has(p.id));
    if (!lk) {
      // No surname to check: fall back to the jersey alone.
      const h = jersey !== null ? byTeamJersey.get(`${team.id}#${jersey}`) : undefined;
      return h && open(h) ? h : null;
    }
    const sameLast = onTeam.filter((p) => nameKey(p.lastName) === lk);
    if (sameLast.length === 1) {
      const p = sameLast[0]!;
      if (firstNamesAgree(nameKey(p.firstName), fk) || p.jersey === jersey) return p;
    } else if (sameLast.length > 1) {
      // Siblings or twins: settle on first name, then jersey.
      const byFirst = sameLast.filter((p) => nameKey(p.firstName) === fk);
      if (byFirst.length === 1) return byFirst[0]!;
      const byNum = sameLast.filter((p) => jersey !== null && p.jersey === jersey);
      if (byNum.length === 1) return byNum[0]!;
    }
    // A surname typo on the right jersey ("McDonald" / "MacDonald").
    const h = jersey !== null ? byTeamJersey.get(`${team.id}#${jersey}`) : undefined;
    if (h && open(h) && fk && nameKey(h.firstName) === fk && editDistance(nameKey(h.lastName), lk) <= 2) return h;
  }

  // Anywhere in the event, by exact full name (a player who moved teams, or a
  // registration team name that matched nothing).
  if (fk && lk) {
    const all = appPlayers.filter(
      (p) => !claimed.has(p.id) && nameKey(p.lastName) === lk && nameKey(p.firstName) === fk,
    );
    if (all.length === 1) return all[0]!;
  }
  return null;
}
