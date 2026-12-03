import { describe, expect, it } from "vitest";
import { buildRecruitingGuide, guideYears, type GuideEventInput } from "../../src/engine/players/recruitingGuide.ts";
import type { Division, HnibEvent, Player, PlayerSummary, Team } from "../../src/engine/types.ts";

function event(id: string, name: string, year = 2026): HnibEvent {
  return {
    id,
    name,
    year,
    venues: [],
    format: "festival",
    hasPlayoffBracket: true,
    seedingRule: "jrhigh_top2_per_division",
    pointSystem: { win: 2, tie: 1, loss: 0 },
  };
}

function team(id: string, name: string, divisionId: string): Team {
  return { id, eventId: "e", divisionId, name };
}

function player(id: string, teamId: string, jersey: number | null, last: string, extra: Partial<Player> = {}): Player {
  return { id, eventId: "e", teamId, jersey, firstName: "A", lastName: last, ...extra };
}

function skater(id: string, gp: number, g: number, a: number): PlayerSummary {
  return { playerId: id, isGoalie: false, gp, goals: g, assists: a, points: g + a, pim: 0 };
}

function input(over: Partial<GuideEventInput> & { event: HnibEvent }): GuideEventInput {
  return { divisions: [], teams: [], players: [], summaries: new Map(), ...over };
}

describe("buildRecruitingGuide", () => {
  const divisions: Division[] = [
    { id: "north", eventId: "e", name: "North", teamIds: [] },
    { id: "south", eventId: "e", name: "South", teamIds: [] },
  ];
  const teams = [team("t3", "Andover", "south"), team("t2", "Wolves", "north"), team("t1", "Bears", "north")];

  it("orders events by name, teams by division then name, players by jersey", () => {
    const players = [
      player("p1", "t1", 19, "Smith"),
      player("p2", "t1", 4, "Jones"),
      player("p3", "t1", null, "Adams"),
      player("p4", "t1", 4, "Brown"),
    ];
    const guide = buildRecruitingGuide([
      input({ event: event("b", "Sophomore Festival") }),
      input({ event: event("a", "Jr. High Festival"), divisions, teams, players }),
    ]);

    expect(guide.events.map((e) => e.event.name)).toEqual(["Jr. High Festival", "Sophomore Festival"]);
    const jr = guide.events[0]!;
    expect(jr.teams.map((t) => t.team.name)).toEqual(["Bears", "Wolves", "Andover"]);
    expect(jr.teams.map((t) => t.divisionName)).toEqual(["North", "North", "South"]);
    // Jersey order; equal jerseys fall back to last name; blank jersey last.
    expect(jr.teams[0]!.skaters.map((e) => e.player.id)).toEqual(["p4", "p2", "p1", "p3"]);
    expect(guide.playerCount).toBe(4);
    expect(guide.teamCount).toBe(3);
  });

  it("splits goaltenders out by summary even when the roster position is blank", () => {
    const players = [player("g1", "t1", 30, "Keeper"), player("s1", "t1", 9, "Shooter", { position: "F" })];
    const summaries = new Map<string, PlayerSummary>([
      ["g1", { playerId: "g1", isGoalie: true, gp: 3, goals: 0, assists: 0, points: 0, pim: 0, gaa: 2.1, savePct: 0.912, saves: 80 }],
      ["s1", skater("s1", 3, 2, 1)],
    ]);
    const guide = buildRecruitingGuide([input({ event: event("a", "Jr"), divisions, teams, players, summaries })]);
    const bears = guide.events[0]!.teams[0]!;
    expect(bears.skaters.map((e) => e.player.id)).toEqual(["s1"]);
    expect(bears.goalies.map((e) => e.player.id)).toEqual(["g1"]);
    expect(bears.goalies[0]!.summary.savePct).toBe(0.912);
  });

  it("runs events in calendar order when start dates are known", () => {
    const guide = buildRecruitingGuide([
      input({ event: event("m", "52nd Annual Boys Major Showcase"), startDate: "2026-07-30T08:00:00" }),
      input({ event: event("c", "2026 Boys Central Festival"), startDate: "2026-06-13T08:00:00" }),
      input({ event: event("x", "Undated Event") }),
    ]);
    expect(guide.events.map((e) => e.event.id)).toEqual(["c", "m", "x"]);
  });

  it("hides division labels when the event has only one real division", () => {
    const single: Division[] = [{ id: "unassigned", eventId: "e", name: "Unassigned", teamIds: [] }];
    const guide = buildRecruitingGuide([
      input({ event: event("a", "Jr"), divisions: single, teams: [team("t1", "Bears", "unassigned")] }),
    ]);
    expect(guide.events[0]!.teams[0]!.divisionName).toBeNull();
  });

  it("gives missing players an empty stat line rather than dropping them", () => {
    const guide = buildRecruitingGuide([
      input({ event: event("a", "Jr"), divisions, teams, players: [player("p1", "t1", 7, "Nostats")] }),
    ]);
    const entry = guide.events[0]!.teams[0]!.skaters[0]!;
    expect(entry.summary).toMatchObject({ gp: 0, goals: 0, assists: 0, points: 0 });
  });

  it("reports readiness issues: no rosters, missing teams, no stats, partial bios", () => {
    const none = buildRecruitingGuide([input({ event: event("a", "Jr"), divisions, teams })]).events[0]!;
    expect(none.issues).toEqual(["No rosters yet. Sync this event from Setup to pull rosters and stats."]);

    const players = [
      player("p1", "t1", 1, "Tall", { heightInches: 72, school: "Andover" }),
      player("p2", "t2", 2, "Plain", { heightInches: 70 }), // hnib.app height alone is not a registration bio
    ];
    const partial = buildRecruitingGuide([input({ event: event("a", "Jr"), divisions, teams, players })]).events[0]!;
    expect(partial.bioCount).toBe(1);
    expect(partial.statCount).toBe(0);
    expect(partial.issues).toEqual([
      "No roster for Andover.",
      "No player stats yet. Re-sync once games are final.",
      "Registration details cover 1 of 2 players.",
    ]);
  });

  it("is ready when every team has a roster with stats and bios", () => {
    const players = teams.map((t, i) => player(`p${i}`, t.id, i + 1, "X", { weightLbs: 170 }));
    const summaries = new Map(players.map((p) => [p.id, skater(p.id, 4, 1, 1)]));
    const ev = buildRecruitingGuide([input({ event: event("a", "Jr"), divisions, teams, players, summaries })]).events[0]!;
    expect(ev.issues).toEqual([]);
    expect(ev.statCount).toBe(3);
  });
});

describe("guideYears", () => {
  it("lists distinct years newest first", () => {
    expect(guideYears([{ year: 2025 }, { year: 2026 }, { year: 2026 }])).toEqual([2026, 2025]);
    expect(guideYears([])).toEqual([]);
  });
});
