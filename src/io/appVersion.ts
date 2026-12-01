// Self-updating deploys. Each build publishes version.json with its build id.
// The running page compares that against the id baked into its own bundle; if
// the server has something newer, the page was served from a stale cache (the
// browser's or the host's), so it reloads onto a URL carrying the new id as a
// query string. A URL the cache has never seen is always fetched fresh, so no
// manual "Flush Cache" or hard refresh is needed after a deploy.

const PARAM = "v";
const ATTEMPT_KEY = "hnib-tournament-expert/update-attempt";

export const BUILD_ID: string = typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : "dev";

export type UpdateDecision = "none" | "reload" | "prompt";

/**
 * What to do given the running build, the newest build on the server, and the
 * build we already tried to reload onto this browser session (if any).
 * - "reload": safe to switch automatically (first check after opening).
 * - "prompt": tell the operator and let them choose when (mid-session, or the
 *   automatic reload already ran once and the cache still served the old page).
 */
export function decideUpdate(
  current: string,
  latest: string | null,
  opts: { atBoot: boolean; attempted: string | null },
): UpdateDecision {
  if (current === "dev" || !latest || latest === current) return "none";
  if (opts.atBoot && opts.attempted !== latest) return "reload";
  return "prompt";
}

/** The current URL with the cache-busting build param set (other params kept). */
export function urlForBuild(href: string, build: string): string {
  const url = new URL(href);
  url.searchParams.set(PARAM, build);
  return url.toString();
}

/** The URL without the build param, or null when there is nothing to strip. */
export function urlWithoutBuildParam(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has(PARAM)) return null;
  url.searchParams.delete(PARAM);
  return url.toString();
}

/** Newest build id published on the server, or null if unknown (dev, offline). */
export async function fetchLatestBuild(): Promise<string | null> {
  if (BUILD_ID === "dev") return null;
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { build?: unknown };
    return typeof data.build === "string" && data.build ? data.build : null;
  } catch {
    return null;
  }
}

export function lastAttemptedBuild(): string | null {
  try {
    return sessionStorage.getItem(ATTEMPT_KEY);
  } catch {
    return null;
  }
}

/** Navigate onto the given build. Event data is in localStorage, so nothing is lost. */
export function reloadToBuild(build: string): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(ATTEMPT_KEY, build);
  } catch {
    /* noop */
  }
  window.location.replace(urlForBuild(window.location.href, build));
}

/** Once running the newest build, tidy the cache-busting param out of the address bar. */
export function cleanBuildParam(): void {
  if (typeof window === "undefined") return;
  const clean = urlWithoutBuildParam(window.location.href);
  if (clean) window.history.replaceState(null, "", clean);
}
