import { describe, expect, it } from "vitest";
import { parseEventList } from "../src/io/eventList.ts";

describe("parseEventList", () => {
  it("reads the hnib.app events table pasted as markdown", () => {
    const text = [
      "Title\tStart Date\tEnd Date\t ",
      "[32nd Annual Girls Major Showcase](https://hnib.app/events/3171c084-927e-4336-bba8-41939699c738/games/)\t06 Aug 2026\t09 Aug 2026\t",
      "  ",
      "[2026 Jr. High Festival](https://hnib.app/events/31f4f37a-991e-4ea1-8e61-8d2551a36443/games/)\t26 Jun 2026\t29 Jun 2026\t",
    ].join("\n");
    expect(parseEventList(text)).toEqual([
      { id: "3171c084-927e-4336-bba8-41939699c738", name: "32nd Annual Girls Major Showcase" },
      { id: "31f4f37a-991e-4ea1-8e61-8d2551a36443", name: "2026 Jr. High Festival" },
    ]);
  });

  it("takes titles from plain text lines, the line above, or none", () => {
    const text = [
      "2026 Boys Central Festival https://hnib.app/events/85566d53-3e74-4e9e-9ed6-1876ed33a012/games/ 13 Jun 2026",
      "2026 Girls Central Festival",
      "https://hnib.app/events/f519b650-354e-4a46-aed6-485520accdb2/games/",
      "e5b2156c-134e-4536-9135-fffc7fdd3423",
      "85566d53-3e74-4e9e-9ed6-1876ed33a012", // duplicate ignored
    ].join("\n");
    expect(parseEventList(text)).toEqual([
      { id: "85566d53-3e74-4e9e-9ed6-1876ed33a012", name: "2026 Boys Central Festival" },
      { id: "f519b650-354e-4a46-aed6-485520accdb2", name: "2026 Girls Central Festival" },
      { id: "e5b2156c-134e-4536-9135-fffc7fdd3423", name: null },
    ]);
  });
});
