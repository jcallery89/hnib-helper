import { describe, expect, it } from "vitest";
import {
  cleanPhone,
  cleanSocial,
  isRegistrationCsv,
  listRegistrationEvents,
  matchRegistrationEvents,
  mergeRegistration,
  parseDob,
} from "../../src/io/importRegistration.ts";
import { parseCsv } from "../../src/io/importPlayers.ts";
import type { Dataset } from "../../src/io/dataset.ts";
import type { Player } from "../../src/engine/types.ts";
import { DEFAULT_POINT_SYSTEM } from "../../src/engine/pointSystem.ts";

// Header shaped exactly like the real HNIB registration export, including the
// PII columns the importer must never read.
const HEADER =
  "Event,Referral,Selection,Notes,Event Team,#,YR,POS,First Name,Last Name,School (Fall),Team (Next Season),P/G Name,Hockey Level,Address,City,ST,ZIP,PG Cell,PG Email,Player Cell,Player Email,DOB,COST,DEP,BAL,APP,Referral,Mail,Import,CC,CC2,Payment,Shoots,G,A,Pts,Ht,Wt,Reg Date,Transaction ID,Payment Status,Social";

function row(overrides: Record<string, string>): string {
  const base: Record<string, string> = {
    Event: "Jr. High 2025", "Event Team": "", "#": "", YR: "9th", POS: "Forward",
    "First Name": "", "Last Name": "", "School (Fall)": "", City: "", ST: "MA",
    Shoots: "Right", Ht: "5'6\"", Wt: "130",
    Address: "12 Private Way", "PG Email": "parent@example.com", DOB: "1/1/11",
    "Transaction ID": "120000000000", "Payment Status": "Paid",
  };
  Object.assign(base, overrides);
  return HEADER.split(",").map((h) => {
    const v = base[h] ?? "";
    return /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
}

function baseDataset(players: Player[] = []): Dataset {
  return {
    event: {
      id: "ev-1", name: "2025 Jr. High Festival", year: 2025, venues: [], format: "festival",
      hasPlayoffBracket: true, seedingRule: "jrhigh_top2_per_division", pointSystem: { ...DEFAULT_POINT_SYSTEM },
    },
    divisions: [{ id: "d", eventId: "ev-1", name: "EAST", teamIds: ["t-mid", "t-bay"] }],
    teams: [
      { id: "t-mid", eventId: "ev-1", divisionId: "d", name: "Middlesex", apiId: "api-mid" },
      { id: "t-bay", eventId: "ev-1", divisionId: "d", name: "Bay State", apiId: "api-bay" },
    ],
    games: [],
    players,
  };
}

const syncedJack: Player = {
  id: "u-jack-api", eventId: "ev-1", teamId: "t-mid", jersey: 9,
  firstName: "Jack", lastName: "Sullivan",
};

describe("tab-separated, single-event registration (no Event column)", () => {
  // Header begins at "Event Team" (no leading Event column), tab-delimited,
  // with a comma inside a field - exactly the failing real-world paste.
  const TSV = [
    "Event Team\t#\tYR\tPOS\tFirst Name\tLast Name\tCity\tST\tDOB\tShoots\tHt\tWt\tTeam (Next Season)",
    "BLACK\t9\tSO\tForward\tAdriana\tBaltazar\tWilbraham\tMA\t4/6/2010\tLeft\t5'6\"\t130\tNorwich Hockey Club, Girls",
    "GRAY\t30\tJR\tGoaltender\tBailey\tBarnett\tDannemora\tNY\t1/15/2009\tLeft\t5'10\"\t230\tNorthshore Wings 19U",
  ].join("\n");

  it("is detected as a registration file by the Event Team column", () => {
    expect(isRegistrationCsv(TSV)).toBe(true);
    expect(listRegistrationEvents(TSV)).toEqual([]); // no Event column -> single event
  });

  function girlsDataset(): Dataset {
    const d = baseDataset([]);
    d.teams = [
      { id: "t-black", eventId: "ev-1", divisionId: "d", name: "BLACK" },
      { id: "t-gray", eventId: "ev-1", divisionId: "d", name: "GRAY" },
    ];
    d.divisions = [{ id: "d", eventId: "ev-1", name: "Major", teamIds: ["t-black", "t-gray"] }];
    return d;
  }

  it("merges all rows (no event filter) and keeps comma-bearing fields intact", () => {
    const { players, report } = mergeRegistration(girlsDataset(), TSV);
    expect(report.created).toBe(2);
    expect(report.unknownTeams).toEqual([]);
    const adriana = players.find((p) => p.lastName === "Baltazar")!;
    expect(adriana).toMatchObject({ teamId: "t-black", jersey: 9, position: "F", birthYear: 2010, shoots: "L", heightInches: 66, weightLbs: 130 });
    expect(adriana.classYear).toBeUndefined(); // grade is ignored; birth year only
    // Comma-bearing field did not shift columns.
    expect(adriana.hometown).toBe("Wilbraham, MA");
  });
});

describe("listRegistrationEvents", () => {
  it("returns distinct events ordered by row count", () => {
    const csv = [HEADER,
      row({ Event: "Sophomore 2025", "Last Name": "A" }),
      row({ Event: "Sophomore 2025", "Last Name": "B" }),
      row({ Event: "Jr. High 2025", "Last Name": "C" }),
    ].join("\n");
    expect(listRegistrationEvents(csv)).toEqual(["Sophomore 2025", "Jr. High 2025"]);
  });
});

describe("mergeRegistration", () => {
  it("enriches a synced player matched by team + jersey, keeping the app identity", () => {
    const csv = [HEADER, row({
      "Event Team": "Middlesex", "#": "9", "First Name": "Jack", "Last Name": "Sullivan",
      POS: "Forward", City: "Andover", ST: "MA", Shoots: "Left", DOB: "5/14/2011",
      Ht: "5'6\"", Wt: "126", "School (Fall)": "St. John's Prep",
    })].join("\n");
    const { players, report } = mergeRegistration(baseDataset([syncedJack]), csv, "Jr. High 2025");

    expect(report.matched).toBe(1);
    expect(report.created).toBe(0);
    const jack = players.find((p) => p.id === "u-jack-api")!; // app id preserved
    expect(jack).toMatchObject({
      birthYear: 2011, // year only, from DOB
      heightInches: 66,
      weightLbs: 126,
      shoots: "L",
      hometown: "Andover, MA",
      school: "St. John's Prep",
    });
  });

  it("never copies address, payment, or notes columns into the dataset", () => {
    const csv = [HEADER, row({ "Event Team": "Middlesex", "#": "9", "First Name": "Jack", "Last Name": "Sullivan",
      ZIP: "01999", Notes: "needs a ride", Payment: "Visa 4111" })].join("\n");
    const { players } = mergeRegistration(baseDataset([syncedJack]), csv, "Jr. High 2025");
    const json = JSON.stringify(players);
    expect(json).not.toContain("Private Way");
    expect(json).not.toContain("01999");
    expect(json).not.toContain("120000000000");
    expect(json).not.toContain("needs a ride");
    expect(json).not.toContain("Visa");
  });

  it("reads the recruiting guide fields: full DOB, grade, next team, level, and contacts", () => {
    const csv = [HEADER, row({
      "Event Team": "Middlesex", "#": "9", "First Name": "Jack", "Last Name": "Sullivan",
      YR: "so", DOB: "3/14/10", "Team (Next Season)": "Austin Prep", "Hockey Level": "HS Varsity",
      "Player Email": " jack@example.com ", "Player Cell": "1-617-555-0100", Social: "jacks_hockey",
      "P/G Name": "Pat Sullivan", "PG Email": "parent@example.com", "PG Cell": "617.555.0199",
    })].join("\n");
    const { players } = mergeRegistration(baseDataset([syncedJack]), csv, "Jr. High 2025");
    const jack = players.find((p) => p.id === "u-jack-api")!;
    expect(jack).toMatchObject({
      dob: "2010-03-14", birthYear: 2010, grade: "SO", nextTeam: "Austin Prep", hockeyLevel: "HS Varsity",
      contact: {
        email: "jack@example.com", cell: "(617) 555-0100", social: "@jacks_hockey",
        parentName: "Pat Sullivan", parentEmail: "parent@example.com", parentCell: "(617) 555-0199",
      },
    });
  });

  it("drops placeholder next-season teams and flags a malformed email", () => {
    const csv = [HEADER, row({ "Event Team": "Middlesex", "#": "9", "First Name": "Jack", "Last Name": "Sullivan",
      "Team (Next Season)": "TBD", "Player Email": "not-an-email" })].join("\n");
    const { players, report } = mergeRegistration(baseDataset([syncedJack]), csv, "Jr. High 2025");
    const jack = players.find((p) => p.id === "u-jack-api")!;
    expect(jack.nextTeam).toBeUndefined();
    expect(jack.contact?.email).toBeUndefined();
    expect(report.suspicious.some((s) => s.includes("player email"))).toBe(true);
  });

  it("flags a name mismatch on the same team + jersey and leaves the player untouched", () => {
    const csv = [HEADER, row({ "Event Team": "Middlesex", "#": "9", "First Name": "Liam", "Last Name": "Doyle" })].join("\n");
    const { players, report } = mergeRegistration(baseDataset([syncedJack]), csv, "Jr. High 2025");
    expect(report.nameMismatches).toHaveLength(1);
    expect(report.nameMismatches[0]).toContain("Middlesex #9");
    const jack = players.find((p) => p.id === "u-jack-api")!;
    expect(jack.lastName).toBe("Sullivan");
    expect(jack.school).toBeUndefined();
  });

  it("creates players with no app counterpart and reports unassigned and unmatched", () => {
    const csv = [HEADER,
      row({ "Event Team": "Bay State", "#": "12", "First Name": "Josh", "Last Name": "Kupka" }),
      row({ "Event Team": "", "#": "", "First Name": "Patrick", "Last Name": "McGibbon" }),
      row({ Event: "Sophomore 2025", "Event Team": "Middlesex", "#": "9", "Last Name": "Other" }),
    ].join("\n");
    const { players, report } = mergeRegistration(baseDataset([syncedJack]), csv, "Jr. High 2025");

    expect(report.created).toBe(1);
    expect(players.some((p) => p.id === "p-t-bay-12" && p.lastName === "Kupka")).toBe(true);
    expect(report.unassigned).toEqual(["Patrick McGibbon"]);
    // Jack got no registration row in the filtered event.
    expect(report.unmatchedAppPlayers.join(" ")).toContain("Sullivan");
    // The Sophomore row was filtered out entirely.
    expect(players.some((p) => p.lastName === "Other")).toBe(false);
  });

  it("flags a numeric hometown and falls back to the synced value", () => {
    const synced: Player = {
      id: "u-kyra", eventId: "ev-1", teamId: "t-mid", jersey: 40,
      firstName: "Kyra", lastName: "Sweeney", hometown: "Hamden, CT", heightInches: 69,
    };
    // Source row has ZIP where City should be -> hometown parses as "6518, CT".
    const csv = [HEADER, row({ "Event Team": "Middlesex", "#": "40", "First Name": "Kyra", "Last Name": "Sweeney", City: "6518", ST: "CT", Ht: "5'9\"", Wt: "145" })].join("\n");
    const { players, report } = mergeRegistration(baseDataset([synced]), csv, "Jr. High 2025");

    const kyra = players.find((p) => p.id === "u-kyra")!;
    expect(kyra.hometown).toBe("Hamden, CT"); // synced value kept, not "6518, CT"
    expect(kyra.heightInches).toBe(69); // valid height still applied (5'9")
    expect(report.suspicious.join(" ")).toContain("hometown");
    expect(report.suspicious.join(" ")).toContain("kept the synced value");
  });

  it("rejects out-of-range height and weight", () => {
    const csv = [HEADER, row({ "Event Team": "Bay State", "#": "7", "First Name": "Tiny", "Last Name": "Tot", Ht: "2'0\"", Wt: "12" })].join("\n");
    const { players, report } = mergeRegistration(baseDataset([]), csv, "Jr. High 2025");
    const p = players.find((x) => x.lastName === "Tot")!;
    expect(p.heightInches).toBeUndefined();
    expect(p.weightLbs).toBeUndefined();
    expect(report.suspicious.length).toBe(2);
  });

  it("treats junk schools and unknown teams correctly", () => {
    const csv = [HEADER,
      row({ "Event Team": "Middlesex", "#": "9", "First Name": "Jack", "Last Name": "Sullivan", "School (Fall)": "Undecided" }),
      row({ "Event Team": "Nowhere", "#": "4", "First Name": "Lost", "Last Name": "Player" }),
    ].join("\n");
    const { players, report } = mergeRegistration(baseDataset([syncedJack]), csv, "Jr. High 2025");
    expect(players.find((p) => p.id === "u-jack-api")!.school).toBeUndefined();
    expect(report.unknownTeams).toEqual(["Nowhere"]);
  });
});

describe("registration field cleaners", () => {
  it("parses DOBs in US and ISO forms and rejects impossible dates", () => {
    expect(parseDob("3/14/10")).toBe("2010-03-14");
    expect(parseDob("03/04/2009")).toBe("2009-03-04");
    expect(parseDob("2011-12-01")).toBe("2011-12-01");
    expect(parseDob("2/30/10")).toBeUndefined();
    expect(parseDob("spring 2010")).toBeUndefined();
  });

  it("formats 10-digit phones and keeps anything else as typed", () => {
    expect(cleanPhone("6175550100")).toBe("(617) 555-0100");
    expect(cleanPhone("+1 (617) 555-0100")).toBe("(617) 555-0100");
    expect(cleanPhone("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(cleanPhone("")).toBeUndefined();
  });

  it("normalizes bare social handles and ignores placeholders", () => {
    expect(cleanSocial("jsmith")).toBe("@jsmith");
    expect(cleanSocial("@j.smith_19")).toBe("@j.smith_19");
    expect(cleanSocial("instagram.com/jsmith")).toBe("instagram.com/jsmith");
    expect(cleanSocial("N/A")).toBeUndefined();
  });
});

describe("matchRegistrationEvents", () => {
  const events = [
    { id: "gm", name: "32nd Annual Girls Major Showcase", year: 2026 },
    { id: "bm", name: "52nd Annual Boys Major Showcase", year: 2026 },
    { id: "so", name: "2026 Sophomore Tournament", year: 2026 },
    { id: "jh", name: "2026 Jr. High Festival", year: 2026 },
    { id: "bnne", name: "2026 Boys MA/NNE Festival", year: 2026 },
    { id: "gne", name: "2026 Girls MA/NE Festival", year: 2026 },
    { id: "bc", name: "2026 Boys Central Festival", year: 2026 },
    { id: "gc", name: "2026 Girls Central Festival", year: 2026 },
    { id: "jh25", name: "2025 Jr. High Festival", year: 2025 },
  ];

  it("pairs each registration event with its festival or showcase", () => {
    const m = matchRegistrationEvents(
      ["Girls Major 2026", "Boys Major 2026", "Sophomore 2026", "Jr. High 2026", "Boys MA/NNE 2026", "Girls NE 2026", "Boys Central 2026", "Girls Central 2026"],
      events,
    );
    expect([...m.values()]).toEqual(["gm", "bm", "so", "jh", "bnne", "gne", "bc", "gc"]);
  });

  it("respects the year and skips values that are not events", () => {
    const m = matchRegistrationEvents(["Jr. High 2025", "CANCELLED", "2027 Credit", "Major 2026"], events);
    expect(m.get("Jr. High 2025")).toBe("jh25");
    expect(m.get("CANCELLED")).toBeNull();
    expect(m.get("2027 Credit")).toBeNull();
    // "Major" alone fits both showcases equally: ambiguous, so not guessed.
    expect(m.get("Major 2026")).toBeNull();
  });
});

describe("parseCsv", () => {
  it("keeps line breaks inside quoted cells in one row", () => {
    const t = parseCsv('a,b,c\n1,"two\nlines",3\n4,5,6\n');
    expect(t).toEqual([["a", "b", "c"], ["1", "two\nlines", "3"], ["4", "5", "6"]]);
  });

  it("still treats a mid-field inch mark as literal and handles CRLF", () => {
    expect(parseCsv('ht,wt\r\n5\'10",150\r\n')).toEqual([["ht", "wt"], ["5'10\"", "150"]]);
  });

  it("falls back to line-by-line reading when a quote never closes", () => {
    expect(parseCsv('a,b\n"oops,1\n2,3')).toEqual([["a", "b"], ["oops,1"], ["2", "3"]]);
  });
});

describe("mergeRegistration: matching when numbers or team names differ", () => {
  const roster = (extra: Player[] = []): Player[] => [
    { id: "a1", eventId: "ev-1", teamId: "t-mid", jersey: 9, firstName: "Jack", lastName: "Sullivan" },
    { id: "a2", eventId: "ev-1", teamId: "t-mid", jersey: 14, firstName: "Liam", lastName: "MacDonald" },
    { id: "a3", eventId: "ev-1", teamId: "t-bay", jersey: 3, firstName: "Owen", lastName: "Price" },
    ...extra,
  ];

  it("matches by name when the registered jersey differs from the roster", () => {
    const csv = [HEADER, row({ "Event Team": "Middlesex", "#": "19", "First Name": "Jack", "Last Name": "Sullivan", Wt: "150" })].join("\n");
    const { players, report } = mergeRegistration(baseDataset(roster()), csv, "Jr. High 2025");
    expect(report.matched).toBe(1);
    expect(report.nameMismatches).toEqual([]);
    const jack = players.find((p) => p.id === "a1")!;
    expect(jack.weightLbs).toBe(150);
    expect(jack.jersey).toBe(9); // the roster number wins
  });

  it("pairs a team name that differs in punctuation or extra words", () => {
    const ds = baseDataset(roster());
    ds.teams[1]!.name = "Bay State Jr. Breakers";
    const csv = [HEADER, row({ "Event Team": "Bay State Jr Breakers 2011s", "#": "3", "First Name": "Owen", "Last Name": "Price", Wt: "160" })].join("\n");
    const { players, report } = mergeRegistration(ds, csv, "Jr. High 2025");
    expect(report.unknownTeams).toEqual([]);
    expect(report.teamMatches).toHaveLength(1);
    expect(players.find((p) => p.id === "a3")!.weightLbs).toBe(160);
  });

  it("finds a player listed under a different team, by full name", () => {
    const csv = [HEADER, row({ "Event Team": "Somewhere Else", "#": "3", "First Name": "Owen", "Last Name": "Price", Wt: "160" })].join("\n");
    const { players, report } = mergeRegistration(baseDataset(roster()), csv, "Jr. High 2025");
    expect(report.matched).toBe(1);
    expect(report.unknownTeams).toEqual([]);
    expect(report.movedTeams[0]).toContain("Bay State");
    expect(players.find((p) => p.id === "a3")!.weightLbs).toBe(160);
  });

  it("accepts nicknames and surname typos, and separates siblings", () => {
    const csv = [HEADER,
      row({ "Event Team": "Middlesex", "#": "14", "First Name": "Liam", "Last Name": "McDonald", Wt: "140" }),
      row({ "Event Team": "Middlesex", "#": "2", "First Name": "Ben", "Last Name": "Sullivan", Wt: "130" }),
      row({ "Event Team": "Middlesex", "#": "9", "First Name": "Jack", "Last Name": "Sullivan", Wt: "150" }),
    ].join("\n");
    const sib: Player = { id: "a4", eventId: "ev-1", teamId: "t-mid", jersey: 2, firstName: "Benjamin", lastName: "Sullivan" };
    const { players, report } = mergeRegistration(baseDataset(roster([sib])), csv, "Jr. High 2025");
    expect(report.matched).toBe(3);
    expect(players.find((p) => p.id === "a2")!.weightLbs).toBe(140);
    expect(players.find((p) => p.id === "a4")!.weightLbs).toBe(130);
    expect(players.find((p) => p.id === "a1")!.weightLbs).toBe(150);
  });

  it("fills a blank roster jersey from registration", () => {
    const blank: Player = { id: "b1", eventId: "ev-1", teamId: "t-bay", jersey: null, firstName: "Ava", lastName: "Reed" };
    const csv = [HEADER, row({ "Event Team": "Bay State", "#": "21", "First Name": "Ava", "Last Name": "Reed" })].join("\n");
    const { players } = mergeRegistration(baseDataset([blank]), csv, "Jr. High 2025");
    expect(players.find((p) => p.id === "b1")!.jersey).toBe(21);
    expect(players).toHaveLength(1);
  });

  it("reports registrants missing from a synced roster instead of adding them", () => {
    const csv = [HEADER, row({ "Event Team": "Middlesex", "#": "30", "First Name": "Zed", "Last Name": "Nobody" })].join("\n");
    const { players, report } = mergeRegistration(baseDataset(roster()), csv, "Jr. High 2025");
    expect(report.created).toBe(0);
    expect(report.notOnRoster).toEqual(["Middlesex #30 Zed Nobody"]);
    expect(players).toHaveLength(3);
  });
});

describe("jerseyOf", () => {
  it("reads numbers and numeric text, rejects the rest", async () => {
    const { jerseyOf } = await import("../../src/io/importApiPlayers.ts");
    expect(jerseyOf(12)).toBe(12);
    expect(jerseyOf("12")).toBe(12);
    expect(jerseyOf(" #7 ")).toBe(7);
    expect(jerseyOf("")).toBeNull();
    expect(jerseyOf("A")).toBeNull();
    expect(jerseyOf(null)).toBeNull();
  });
});

describe("makeTeamResolver", () => {
  it("pairs festival and showcase team labels with the event's team names", async () => {
    const { makeTeamResolver } = await import("../../src/io/importRegistration.ts");
    const teams = ["Black", "Gold", "Atlantic", "Mid-Atlantic", "Coastal", "Central/West", "Central"].map((name) => ({ name }));
    const r = makeTeamResolver(teams);
    expect(r("LAVALLEE-BLACK")?.team.name).toBe("Black");
    expect(r("ZOBLER_WHITE")).toBeNull();
    expect(r("GOLD-GOOGINS")?.team.name).toBe("Gold");
    expect(r("Coastal (D.C.)")).toEqual({ team: { name: "Coastal" }, fuzzy: false });
    expect(r("Mid-Atlantic (G.M.)")?.team.name).toBe("Mid-Atlantic");
    expect(r("Atlantic (B.P.)")?.team.name).toBe("Atlantic");
    expect(r("Central/West")).toEqual({ team: { name: "Central/West" }, fuzzy: false });
    expect(r("Central (P.B.)")?.team.name).toBe("Central");
  });
});

describe("makeTeamResolver with coaches", () => {
  it("uses the hnib.app coach to settle a label whose coach name is also a color", async () => {
    const { makeTeamResolver } = await import("../../src/io/importRegistration.ts");
    const teams = [
      { name: "Green", coach: "Pat Lewis (Andover HS)" },
      { name: "Gold", coach: "Sam Green" },
      { name: "White", coach: "Chris Googins (Pembroke HS)" },
    ];
    const r = makeTeamResolver(teams);
    expect(r("GREEN-GOLD")?.team.name).toBe("Gold"); // Coach Green's Gold team
    expect(r("GREEN-LEWIS")?.team.name).toBe("Green");
    expect(r("LEWIS_GREEN")?.team.name).toBe("Green");
    expect(r("GOOGINS")?.team.name).toBe("White"); // coach only
    expect(r("Green")).toEqual({ team: teams[0], fuzzy: false }); // exact still wins
  });

  it("reads coach surnames from the hnib.app coach field", async () => {
    const { coachSurnames } = await import("../../src/io/importRegistration.ts");
    expect(coachSurnames("Chris Googins (Pembroke HS)")).toEqual(["googins"]);
    expect(coachSurnames("A. Smith / Bob Jones Jr.")).toEqual(["smith", "jones"]);
    expect(coachSurnames("Mike O'Brien & Dan Connolly")).toEqual(["obrien", "connolly"]);
    expect(coachSurnames("")).toEqual([]);
  });
});

it("pairs an apostrophe surname label with that coach's team", async () => {
  const { makeTeamResolver } = await import("../../src/io/importRegistration.ts");
  const r = makeTeamResolver([{ name: "Red", coach: "Mike O'Brien" }, { name: "Gold", coach: "Dan Red" }]);
  expect(r("O'BRIEN-RED")?.team.name).toBe("Red");
  expect(r("RED-GOLD")?.team.name).toBe("Gold");
});
