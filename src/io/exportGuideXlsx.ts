// Recruiting guide as an Excel workbook: an "All Players" sheet first (with
// an Event column, for sorting and filtering across the season), then one
// sheet per event. Header row is frozen and filterable. The Excel library is
// loaded only when this runs, so it never slows the tool's first load.

import {
  guideColumns,
  guideEventRows,
  type GuideCell,
  type GuideColumn,
  type RecruitingGuide,
} from "../engine/players/recruitingGuide.ts";

const NAVY = "FF1C2660";
const ZEBRA = "FFF3F6FB";

export async function buildGuideWorkbook(
  guide: RecruitingGuide,
  opts: { includeContacts: boolean; title: string },
): Promise<ArrayBuffer> {
  const mod = (await import("exceljs")) as unknown as { default?: unknown };
  // The package is CommonJS in Node and UMD in the browser build.
  const ExcelJS = (mod.default ?? mod) as typeof import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "HNIB Tournament Expert";
  wb.title = opts.title;

  const used = new Set<string>();
  const all = guide.events.flatMap((ev) => guideEventRows(ev));
  addSheet(wb, "All Players", guideColumns({ includeEvent: true, includeContacts: opts.includeContacts }), all, used);
  for (const ev of guide.events) {
    addSheet(
      wb,
      ev.event.name,
      guideColumns({ includeEvent: false, includeContacts: opts.includeContacts }),
      guideEventRows(ev),
      used,
    );
  }
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

function addSheet(
  wb: import("exceljs").Workbook,
  name: string,
  columns: GuideColumn[],
  rows: Array<Record<string, GuideCell>>,
  used: Set<string>,
): void {
  const ws = wb.addWorksheet(sheetName(name, used), {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  ws.columns = columns.map((c) => ({ key: c.key, header: c.header, width: c.width }));

  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
  header.alignment = { vertical: "middle" };
  header.height = 20;

  rows.forEach((r, i) => {
    const row = ws.addRow(columns.map((c) => cellValue(c, r[c.key] ?? null)));
    if (i % 2 === 1) row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ZEBRA } };
  });
  columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    if (c.kind === "date") col.numFmt = "m/d/yyyy";
    if (c.kind === "gaa") col.numFmt = "0.00";
    if (c.kind === "savePct") col.numFmt = ".000";
  });
  if (rows.length > 0) {
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  }
}

function cellValue(col: GuideColumn, v: GuideCell): string | number | Date | null {
  if (v === null || v === "") return null;
  if (col.kind === "date" && typeof v === "string") {
    const [y, m, d] = v.split("-").map(Number);
    return y && m && d ? new Date(Date.UTC(y, m - 1, d)) : v;
  }
  return v;
}

/** Excel sheet names: max 31 chars, none of []:*?/\, unique (case-insensitive). */
export function sheetName(name: string, used: Set<string>): string {
  let clean = name.replace(/[[\]:*?/\\]+/g, "-").replace(/\s+/g, " ").trim() || "Sheet";
  // Too long: drop "32nd Annual" before cutting anything meaningful.
  if (clean.length > 31) clean = clean.replace(/\b\d+(st|nd|rd|th)\s+annual\s+/i, "").replace(/\bannual\s+/i, "");
  const base = clean.slice(0, 31).trim();
  let candidate = base;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    candidate = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}
