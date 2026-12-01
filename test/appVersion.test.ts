import { describe, expect, it } from "vitest";
import { buildLabel, decideUpdate, urlForBuild, urlWithoutBuildParam } from "../src/io/appVersion.ts";

describe("decideUpdate", () => {
  const boot = { atBoot: true, attempted: null };

  it("does nothing when current, unknown, or running the dev server", () => {
    expect(decideUpdate("b1", "b1", boot)).toBe("none");
    expect(decideUpdate("b1", null, boot)).toBe("none");
    expect(decideUpdate("dev", "b2", boot)).toBe("none");
  });

  it("reloads automatically on open when a newer build is on the server", () => {
    expect(decideUpdate("b1", "b2", boot)).toBe("reload");
  });

  it("asks instead of reloading in an open tab", () => {
    expect(decideUpdate("b1", "b2", { atBoot: false, attempted: null })).toBe("prompt");
  });

  it("never loops: if the reload onto that build already ran, it asks instead", () => {
    expect(decideUpdate("b1", "b2", { atBoot: true, attempted: "b2" })).toBe("prompt");
    // A later build still gets its own automatic attempt.
    expect(decideUpdate("b1", "b3", { atBoot: true, attempted: "b2" })).toBe("reload");
  });
});

describe("build URL param", () => {
  it("sets the build param and keeps the event pin", () => {
    expect(urlForBuild("https://x.com/tournament/?event=abc", "b2")).toBe(
      "https://x.com/tournament/?event=abc&v=b2",
    );
    expect(urlForBuild("https://x.com/tournament/?v=b1&event=abc", "b2")).toBe(
      "https://x.com/tournament/?v=b2&event=abc",
    );
  });

  it("strips only the build param, and reports when there is none", () => {
    expect(urlWithoutBuildParam("https://x.com/t/?event=abc&v=b2")).toBe("https://x.com/t/?event=abc");
    expect(urlWithoutBuildParam("https://x.com/t/?event=abc")).toBeNull();
  });
});

describe("buildLabel", () => {
  it("formats a build id as a readable date and time", () => {
    expect(buildLabel("20261201T175420Z", "en-US", "America/New_York")).toBe("Dec 1, 2026, 12:54 PM");
  });

  it("returns null for the dev server or an unknown id", () => {
    expect(buildLabel("dev")).toBeNull();
    expect(buildLabel("garbage")).toBeNull();
  });
});
