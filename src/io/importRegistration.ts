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
 * Matching is by team name + jersey number, with the last name as the safety
 * check: a row that lands on an app roster spot with a DIFFERENT last name is
 * flagged and left untouched rather than silently merged. Matched players keep
 * their app identity (id, team, jersey - so game-log fetches keep working) and
 * gain the registration bio. Rows with no app counterpart become new players.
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

  const teamByName = new Map(dataset.teams.map((t) => [normalize(t.name), t]));
  const players = (dataset.players ?? []).map((p) => ({ ...p }));
  const preexistingIds = new Set(players.map((p) => p.id));
  const byTeamJersey = new Map(
    players.filter((p) => p.jersey !== null).map((p) => [`${p.teamId}#${p.jersey}`, p]),
  );
  const touched = new Set<string>();
  const unknownTeams = new Set<string>();
  const cell = (row: string[], k: SafeCol) => (col[k] >= 0 ? (row[col[k]] ?? "").trim() : "");

  for (let r = 1; r < table.length; r++) {
    const row = table[r];
    if (doFilter && cell(row, "event") !== eventFilter) continue;

    const first = cell(row, "first");
    const last = cell(row, "last");
    const teamName = cell(row, "team");
    const jersey = parseJersey(cell(row, "jersey"));
    const fullName = `${first} ${last}`.trim() || `row ${r + 1}`;

    if (!teamName || jersey === null) {
      report.unassigned.push(fullName);
      continue;
    }
    const team = teamByName.get(normalize(teamName));
    if (!team) {
      unknownTeams.add(teamName);
      continue;
    }

    const { fields, suspect } = cleanBio((k) => cell(row, k), dataset.event.year);
    const where = `${team.name} #${jersey} ${fullName}`.trim();

    const existing = byTeamJersey.get(`${team.id}#${jersey}`);
    if (existing) {
      const appLast = existing.lastName.trim();
      if (appLast && last && normalize(appLast) !== normalize(last)) {
        report.nameMismatches.push(
          `${team.name} #${jersey}: registration says ${fullName}, app roster says ${existing.firstName} ${existing.lastName}.`,
        );
        touched.add(existing.id);
        continue;
      }
      // Only valid registration fields overwrite; anything missing or flagged
      // falls back to the value the hnib.app (Tourno) sync already provided.
      Object.assign(existing, fields);
      for (const s of suspect) {
        const had = (existing as Record<string, unknown>)[s.key] != null && !(s.key in fields);
        report.suspicious.push(`${where}: ${s.label} "${s.raw}" looks off; ${had ? "kept the synced value" : "left blank"}.`);
      }
      if (!existing.firstName && first) existing.firstName = first;
      if (!existing.lastName && last) existing.lastName = last;
      touched.add(existing.id);
      report.matched++;
    } else {
      players.push({
        id: `p-${team.id}-${jersey}`,
        eventId: dataset.event.id,
        teamId: team.id,
        jersey,
        firstName: first,
        lastName: last,
        ...fields,
      });
      for (const s of suspect) {
        report.suspicious.push(`${where}: ${s.label} "${s.raw}" looks off; left blank (no synced data to fall back on).`);
      }
      report.created++;
    }
  }

  report.unknownTeams = [...unknownTeams];
  // App roster spots that no registration row claimed - worth a human look.
  report.unmatchedAppPlayers = players
    .filter((p) => preexistingIds.has(p.id) && !touched.has(p.id))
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
