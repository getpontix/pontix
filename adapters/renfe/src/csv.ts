/**
 * A small CSV reader for GTFS text files.
 *
 * Streams one row at a time instead of building the whole table, because
 * `stop_times.txt` is the biggest file in the feed and only a few of its
 * columns are kept. Handles a leading BOM, CRLF, quoted fields and doubled
 * quotes; a quoted field containing a line break is not part of GTFS in
 * practice and is not supported.
 */
export function splitLine(line: string): string[] {
  if (!line.includes('"')) return line.split(",");

  const fields: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i] as string;
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      fields.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

/** A row, read by column name. A column the file does not have reads as the empty string. */
export type Row = (column: string) => string;

/**
 * Calls `visit` for every data row. Values are trimmed. The header decides the
 * columns, so a feed that reorders or adds columns keeps working.
 */
export function forEachRow(text: string, visit: (row: Row) => void): void {
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let columns: Map<string, number> | undefined;
  let fields: string[] = [];
  const row: Row = (column) => {
    const index = columns?.get(column);
    return index === undefined ? "" : (fields[index] ?? "").trim();
  };

  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    let line = text.slice(start, end);
    start = end + 1;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.trim() === "") continue;

    fields = splitLine(line);
    if (columns === undefined) {
      columns = new Map(fields.map((name, index) => [name.trim(), index]));
      continue;
    }
    visit(row);
  }
}
