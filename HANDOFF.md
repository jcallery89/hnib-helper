# HNIB Tournament Expert - Project Handoff

A browser-only tool for running Hockey Night in Boston summer-festival competition:
schedules, standings, tiebreakers, playoff seeding, player stats and recruiting
cards, and an on-brand bracket export. Static build, deployed to SiteGround
`public_html`. No backend or database; all state lives in the browser.

Attach this file (and ideally `CLAUDE.md`) when starting a new session.

---

## How to run, build, deploy

```bash
npm install
npm run dev        # local dev server (http://localhost:5173)
npm test           # full test suite (vitest)
npm run build      # type-check + static bundle into dist/
```

**Deploy (SiteGround):** automatic. `.github/workflows/deploy.yml` tests,
builds, and uploads over SSH on every push to `claude/stoic-babbage-toy386`
(or "Run workflow" in the Actions tab), once the `SG_*` secrets are set; see
`DEPLOY.md`. No cache flush or hard refresh: each build publishes
`version.json` and the app (`src/io/appVersion.ts`) reloads itself onto a newer
build, or shows an "Update now" bar in a tab that is already open. `dist/`
ships `.htaccess` files (page never cached, hashed `assets/` cached a year).
Manual fallback: upload the contents of `dist/` (dotfiles included) into
`public_html/tournament`. `base: './'` keeps asset paths relative so it works
in any folder. `dist/` also contains `hnib-proxy.php`, an optional read-only
relay (see "Live sync").

Stack: Vite + TypeScript + Preact, Vitest, `html-to-image` for PNG export.
~134 tests currently pass.

---

## Architecture (layers are kept separate on purpose)

- `src/engine/` - PURE, side-effect-free (no DOM, no Preact, no I/O). Portable
  (could be lifted into Google Apps Script).
  - `types.ts` - all data types (Event, Division, Team, Game, Player, etc.)
  - `standings.ts` - games -> standings (Win 2 / Tie 1 / Loss 0, configurable)
  - `tiebreak/` - the ONE tie-breaking procedure (see below)
  - `playoff/field.ts` - seeded 8-team field; `playoff/bracket.ts` - bracket;
    `playoff/rules.ts` - seeding + tiebreak rules text for the Schedule page
  - `schedule/` - Phase 1 matchups (circle method + crossovers) and Phase 2
    placement (greedy + local search), re-flow diff, fairness report
  - `players/summary.ts` - aggregate stat lines -> per-player summary;
    `players/writeup.ts` - generated scouting report text
- `src/render/` - SVG renderers + PNG export. `bracket/`, `player/PlayerCard.tsx`,
  `brand.ts` (bundled brand assets as data URLs), `exportImage.ts`.
- `src/io/` - data in/out. `dataset.ts` (the Dataset shape), `session.ts`
  (multi-event localStorage), `sampleData.ts`, CSV importers, the Tourno API
  importers and `sync.ts`.
- `src/ui/` - Preact views (`views/*`) and `state/store.ts` (derived data).
- `src/styles/` - light theme tokens (matches the HNIB mobile app).
- `src/assets/brand/` - logo, card strips, watermark from the HNIB asset pack.
- `test/` - engine fixtures (tiebreak, field, schedule), importers, render smoke.

---

## The app (tabs)

Header has the event title, an **event switcher** (multi-event), and a sync
control bar with **"Results as of"** (a date/time cutoff for scenario analysis),
plus **Sync now / Auto-sync (3 min)** when the event was loaded from hnib.app.

- **Results** - enter round-robin scores; everything recomputes live.
- **Standings** - per-division ranked tables with explainable tiebreak notes.
- **Bracket** - seeded 8-team single elim; enter playoff results; export on-brand
  PNG (1080x1350 / 1920 / 1080).
- **Schedule** - generate a balanced schedule, re-flow under constraints, fairness
  report; the **playoff seeding + tie-breaking rules** are printed at the bottom.
- **Players** - per-team rosters; player card preview + PNG export; on-demand
  game log; editable scouting report.
- **Stats** - ALL players in sortable tables (skaters: GP/G/A/PTS; goalies:
  GP/GAA/SV%), team filter, **All-Star flagging** (star toggle) with an
  All-Star Pool and CSV export.
- **Setup** - sync/import events, assign divisions, event settings, data
  reset/remove, CSV/JSON export, registration import.

---

## Domain rules (confirmed; do not silently change)

- Point system: Win 2 / Tie 1 / Loss 0.
- ONE tie-breaking procedure, same for Jr. High and Sophomore, applied to teams
  tied on points and to every seeding/placing step:
  1. Points (the grouping) 2. Most Wins 3. Head-to-Head - ONLY when exactly two
  teams are tied (skipped for 3+) 4. Goals Against (fewest) 5. Goals For (most)
  6. Coin flip (auto, timestamped) 7. Director discretion (manual, not automated).
  - Head-to-Head is a mini-table among the tied teams; no-op unless the group is
    exactly two. When a team breaks out of a 3+ tie the procedure RESTARTS for
    the rest, so a group that narrows to two then gets head-to-head.
  - No plus/minus in tiebreaking. Every decision is logged/explainable.
- Seeding: "top two per division" for both events. Division winners take the top
  tier, runners-up the next, wildcards the best of the rest. 2 divisions
  (Jr. High) -> seeds 1-2 / 3-4 / 5-8; 3 divisions (Sophomore) -> 1-3 / 4-6 / 7-8.
  Division count is data-driven. 8-team single elim, 1v8 / 4v5 / 2v7 / 3v6.
- Min rest window 120 min; target 4 games/team (scheduler).
- Round robin allows ties (no OT). Playoff ties: prelim/QF/SF shootout; final is
  3-on-3 OT then shootout; `decidedBy` recorded.

---

## Live data: the Tourno API (hnib.app)

The HNIB app is built on Tourno. Public read API at `https://hnib.app/api`:
`/event/{id}`, `/schedule/{eventId}`, `/teams/{eventId}`, `/standings/{eventId}`,
`/team/{teamId}`, `/player_profile/{id}`, `/game/{id}`, `/leaders/{eventId}`.

- **Setup -> Sync event** with the event UUID pulls schedule, scores, real team
  colors, exact playoff rounds (from each game's Description), divisions, every
  team roster with player stats, and the leaders board. The 2025 Jr. High event
  id is `63655fc1-1db9-46a5-a948-44f63d297810`.
- `src/io/sync.ts` tries the browser call first; if blocked (CORS) it falls back
  to `public/hnib-proxy.php` (a same-origin, whitelist-only GET relay) shipped in
  `dist/`. Re-sync PRESERVES all local work: playoff results, All-Star flags,
  scouting writeups, fetched game logs.
- Game logs (`/player_profile/{id}`) are fetched on demand per player.
- Cannot be reached from the build/dev environment (network policy), only from a
  real browser. To capture sample API JSON, open the URL in a browser.

---

## Data model & storage

- `Dataset` (`src/io/dataset.ts`): event, divisions, teams, games, plus optional
  `bracketResults`, `players`, `playerStats`, `leaders`, `playerGameLogs`,
  `playerWriteups`, `allStarIds`.
- `Player`: keyed by id; `jersey` is unique within a team, NOT globally. Has
  `birthYear` (the age-group differentiator), `position`, `shoots`, height/weight,
  `hometown`, `school`, optional `photoUrl`. `classYear` is legacy/fallback.
- **Multi-event** (`src/io/session.ts`): each event saved under its own
  localStorage key with an index + active pointer. Header switcher; a tab can be
  pinned to one event with `?event=<id>` so two festivals run in two tabs, each
  with its own auto-sync. `window` access is guarded for SSR/tests.

---

## Recruiting Guide tab

Three steps for a whole season: (1) paste the hnib.app events table (markdown
links, URLs, or bare ids; `src/io/eventList.ts`) and sync every event in turn,
each saved under its title; (2) choose the registration CSV once: each
registration "Event" value is paired with a saved event by name
(`matchRegistrationEvents`, editable dropdowns) and merged; (3) print/PDF
(landscape, a contact line under each player) or Download Excel (All Players
sheet + one sheet per event; `src/io/exportGuideXlsx.ts`, exceljs loaded on
demand). An "Include contact info" toggle drops contacts from both outputs.
Events run in calendar order (first game date).

## Shared data across machines

`public/hnib-store.php` + `src/io/sharedStore.ts`. localStorage stays the
working copy; every local save (`session.onLocalChange`) uploads a few seconds
later, and the app pulls other machines' changes on open, on focus, and every
minute. Each event has a server revision; an upload based on an older revision
gets 409 and the browser takes the newer copy instead (a stale machine never
overwrites newer work). Removals leave a marker so they reach other machines.
Data is stored in `hnib-tournament-data/` BESIDE public_html (no URL reaches
it), owner-only permissions, and every request needs the passphrase; only its
SHA-256 is on the server, written by the deploy workflow from the
`HNIB_STORE_KEY` secret (`scripts/sg-store-setup.sh`). A browser connects once
in Setup > "Shared data". The built-in sample events never share.

## Registration import (Recruiting Guide, Setup, or Players)

HNIB registration exports (one big multi-event CSV/TSV, or a single-event paste)
are matched to synced rosters **by name** (`src/io/importRegistration.ts`),
because registration jerseys and team labels differ from hnib.app: festival
teams register as coach + color ("LAVALLEE-BLACK" for team "Black"), Sophomore
teams carry coach initials ("Coastal (D.C.)"); HNIB labels teams this way on
purpose for tracking. Teams pair by exact name, else by score: words shared
with the team name plus a strong bonus when the label names that team's coach
(the hnib.app coach field), so "GREEN-GOLD" goes to Coach Green's Gold team; players by surname on that team (first name or
jersey agreeing), a surname typo on the right jersey, or an exact full name
anywhere in the event. A jersey held by a different name is flagged, never
overwritten. Registrants missing from a synced roster are reported, not added.
Checked against the real 2026 rosters: 1,480 of 1,491 matched; the rest are
CANCELLED/credit registrations or players registered in another event.
Detected by the "Event Team" column; an event picker appears only if the file
spans multiple events.

- Reads hockey fields (name, team, jersey, position, shoots, height, weight,
  hometown city+state, school, full DOB, grade/YR, next-season team, hockey
  level) plus, for the recruiting guide, player email/cell, social handle, and
  parent/guardian name/email/cell (decided by JC, Dec 2026). Street address,
  ZIP, payment, balances, notes, and referral columns are never read.
- The repo is PUBLIC: never commit registration files or exported guides.
  `.gitignore` blocks `*.csv`, `*.xlsx`, `*.xls` (test fixtures excepted).
- Tab- and comma-delimited both work; the parser auto-detects the delimiter,
  allows line breaks inside quoted cells, and treats a mid-field quote (the
  inch mark in 5'10") as literal.
- Re-sync keeps registration details (`carryForwardRegistration` in
  `src/io/sync.ts`): enriched players keep their registration values, and
  registration-only players stay while their team + jersey is free.
- Validates fields; flags suspicious values (numeric hometown from a ZIP/City
  swap, out-of-range height/weight/birth year) and falls back to synced data.
- Match report shows enriched/created counts, name mismatches, unknown teams,
  unmatched roster spots, and flagged values.

---

## Player cards & brand

- Light theme matching the HNIB mobile app: white cards, royal-blue accents
  (#344eaa), deep navy text (#1c2660). Tokens in `src/styles/tokens.css` and
  `src/render/bracket/theme.ts`. Fonts: Teko (headings) + Barlow Condensed.
- Card: hero name + team-color chip + jersey number, bio strip (BORN year, POS,
  HT/WT, SHOOTS, HOMETOWN), GAME LOGS table (sized for up to 12 games), TOTALS
  row, SCOUTING REPORT, navy watermark, brand header/footer strips. Initials-
  circle placeholder until headshots arrive (`photoUrl`).
- Brand voice: no em dashes; no exclamation points in coach-facing copy.

---

## Known quirks / decisions

- The Tourno box score often reports GP as 0; the tool falls back to the team's
  completed-game count (overstates goalie GP since goalies split starts).
- Goalie GAA / SV% prefer the API's published rates (accurate for split starts).
- A player is treated as a goalie if position is "G" OR any stat line has goalie
  data (saves/shots/GA) - catches blank-position goalies.
- Sync controls only appear for events loaded by their hnib.app id (the Sync
  button sets that). JSON-paste/demo events show a hint instead.

---

## Open / possible next steps

- All-Star roster builder from the flagged pool (balanced squads, exportable).
- Read divisions automatically from the standings page if needed.
- Headshots into the card avatar once registration provides photo URLs.
- Fuller AI-written scouting reports (needs an API key path; static site cannot
  safely hold a secret - would require a small server piece).
- CP-SAT scheduler upgrade (current Phase 2 is greedy + local search in JS).

---

## Git

Work is on branch `claude/stoic-babbage-toy386` (repo `jcallery89/hnib-helper`).
Build + test before committing: `npm run build && npm test`.
