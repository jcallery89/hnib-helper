import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { buildGuideWorkbook, sheetName } from "../../src/io/exportGuideXlsx.ts";
import { buildRecruitingGuide } from "../../src/engine/players/recruitingGuide.ts";
import type { HnibEvent, Player, PlayerSummary } from "../../src/engine/types.ts";

const ev = (id: string, name: string): HnibEvent => ({
  id, name, year: 2026, venues: [], format: "festival", hasPlayoffBracket: true,
  seedingRule: "jrhigh_top2_per_division", pointSystem: { win: 2, tie: 1, loss: 0 },
});

const jack: Player = {
  id: "p1", eventId: "a", teamId: "t1", jersey: 9, firstName: "Jack", lastName: "Sullivan", position: "F",
  dob: "2010-03-14", birthYear: 2010, grade: "SO", heightInches: 70, weightLbs: 160, shoots: "L",
  hometown: "Andover, MA", school: "Austin Prep", nextTeam: "Austin Prep Varsity", hockeyLevel: "HS Varsity",
  contact: { email: "jack@example.com", cell: "(617) 555-0100", social: "@jack", parentName: "Pat Sullivan" },
};
const goalie: Player = { id: "p2", eventId: "a", teamId: "t1", jersey: 30, firstName: "Gus", lastName: "Keeper", position: "G" };

function guide() {
  const summaries = new Map<string, PlayerSummary>([
    ["p1", { playerId: "p1", isGoalie: false, gp: 4, goals: 3, assists: 2, points: 5, pim: 0 }],
    ["p2", { playerId: "p2", isGoalie: true, gp: 2, goals: 0, assists: 0, points: 0, pim: 0, gaa: 2.5, savePct: 0.912 }],
  ]);
  return buildRecruitingGuide([
    { event: ev("a", "2026 Boys MA/NNE Festival"), divisions: [], teams: [{ id: "t1", eventId: "a", divisionId: "d", name: "Bay State" }], players: [jack, goalie], summaries },
    { event: ev("b", "2026 Girls Central Festival"), divisions: [], teams: [], players: [], summaries: new Map() },
  ]);
}

async function read(buf: ArrayBuffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  return wb;
}

describe("buildGuideWorkbook", () => {
  it("writes an All Players sheet plus one sheet per event with typed cells", async () => {
    const wb = await read(await buildGuideWorkbook(guide(), { includeContacts: true, title: "2026 Recruiting Guide" }));
    expect(wb.worksheets.map((w) => w.name)).toEqual(["All Players", "2026 Boys MA-NNE Festival", "2026 Girls Central Festival"]);

    const all = wb.getWorksheet("All Players")!;
    const header = (all.getRow(1).values as unknown[]).slice(1);
    expect(header.slice(0, 4)).toEqual(["Event", "Division", "Team", "#"]);
    expect(header).toContain("Player Email");
    expect(header).toContain("Parent/Guardian");

    const col = (name: string) => header.indexOf(name) + 1;
    const r2 = all.getRow(2);
    expect(r2.getCell(col("Last")).value).toBe("Sullivan");
    expect((r2.getCell(col("DOB")).value as Date).toISOString().slice(0, 10)).toBe("2010-03-14");
    expect(r2.getCell(col("Ht")).value).toBe("5'10\"");
    expect(r2.getCell(col("PTS")).value).toBe(5);
    expect(r2.getCell(col("Player Email")).value).toBe("jack@example.com");

    const r3 = all.getRow(3);
    expect(r3.getCell(col("Pos")).value).toBe("G");
    expect(r3.getCell(col("SV%")).value).toBe(0.912);
    expect(r3.getCell(col("PTS")).value).toBeNull();
  });

  it("leaves every contact column out when contacts are excluded", async () => {
    const wb = await read(await buildGuideWorkbook(guide(), { includeContacts: false, title: "x" }));
    const all = wb.getWorksheet("All Players")!;
    const header = (all.getRow(1).values as unknown[]).slice(1);
    expect(header).not.toContain("Player Email");
    expect(header).not.toContain("Parent Cell");
    const text = JSON.stringify(all.getSheetValues());
    expect(text).not.toContain("jack@example.com");
    expect(text).not.toContain("Pat Sullivan");
  });
});

describe("sheetName", () => {
  it("strips illegal characters, truncates to 31, and de-duplicates", () => {
    const used = new Set<string>();
    expect(sheetName("2026 Boys MA/NNE Festival", used)).toBe("2026 Boys MA-NNE Festival");
    expect(sheetName("32nd Annual Girls Major Showcase", used)).toBe("Girls Major Showcase");
    const long = "2026 Boys Major Showcase Extended Edition";
    const a = sheetName(long, used);
    const b = sheetName(long, used);
    expect(a).toHaveLength(31);
    expect(b.length).toBeLessThanOrEqual(31);
    expect(b.endsWith(" (2)")).toBe(true);
  });
});
