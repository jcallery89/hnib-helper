// Parse a pasted list of hnib.app events into ids + titles, for bulk sync.
// Accepts the hnib.app events table copied as text or markdown
// ("[2026 Jr. High Festival](https://hnib.app/events/<id>/games/)  26 Jun 2026 ..."),
// bare links, or bare ids, one event per line. A title on the line above a
// bare link is picked up too.

export interface EventListEntry {
  id: string;
  name: string | null;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DATE = /\b\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/gi;

export function parseEventList(text: string): EventListEntry[] {
  const out: EventListEntry[] = [];
  const seen = new Set<string>();
  let pendingTitle: string | null = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(UUID);
    if (!m) {
      // A line with no id may be the title for a link on the next line.
      const t = cleanTitle(line);
      pendingTitle = t || pendingTitle;
      continue;
    }
    const id = m[0].toLowerCase();
    const md = line.match(/\[([^\]]+)\]\(/);
    const name = (md ? md[1].trim() : cleanTitle(line)) || pendingTitle;
    pendingTitle = null;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: name || null });
  }
  return out;
}

function cleanTitle(line: string): string {
  return line
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(new RegExp(UUID.source, "gi"), " ")
    .replace(DATE, " ")
    .replace(/[\t|()[\]]+/g, " ")
    .replace(/\b(title|start date|end date)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}
