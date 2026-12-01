import { describe, expect, it } from "vitest";
import { carryForwardRegistration } from "../../src/io/sync.ts";
import type { Dataset } from "../../src/io/dataset.ts";
import type { Player } from "../../src/engine/types.ts";

const ds = { teams: [{ id: "t1" }, { id: "t2" }] } as unknown as Dataset;
const p = (id: string, teamId: string, jersey: number, extra: Partial<Player> = {}): Player => ({
  id, eventId: "e", teamId, jersey, firstName: "A", lastName: "B", ...extra,
});

describe("carryForwardRegistration", () => {
  it("keeps registration fields and registration values for shared fields", () => {
    const prev = [p("api-1", "t1", 9, { heightInches: 70, hometown: "Andover, MA", dob: "2010-03-14", grade: "SO", contact: { email: "a@b.co" } })];
    const next = [p("api-1", "t1", 9, { heightInches: 68, hometown: "Andover", position: "F" })];
    const [out] = carryForwardRegistration(next, prev, ds);
    expect(out).toMatchObject({ heightInches: 70, hometown: "Andover, MA", dob: "2010-03-14", grade: "SO", position: "F", contact: { email: "a@b.co" } });
  });

  it("only fills gaps for a player never enriched by registration", () => {
    const prev = [p("api-1", "t1", 9, { heightInches: 70, shoots: "L" })];
    const next = [p("api-1", "t1", 9, { heightInches: 68 })];
    expect(carryForwardRegistration(next, prev, ds)[0]).toMatchObject({ heightInches: 68, shoots: "L" });
  });

  it("keeps registration-only players unless their team is gone or their spot is taken", () => {
    const prev = [
      p("p-t1-12", "t1", 12, { grade: "JR" }), // kept
      p("p-t1-9", "t1", 9, { grade: "JR" }), // jersey 9 now held by an API player
      p("p-gone-4", "t9", 4, { grade: "JR" }), // team no longer in the event
      p("api-old", "t2", 3), // plain API player who left the roster: not kept
    ];
    const next = [p("api-1", "t1", 9)];
    const ids = carryForwardRegistration(next, prev, ds).map((x) => x.id);
    expect(ids).toEqual(["api-1", "p-t1-12"]);
  });
});
