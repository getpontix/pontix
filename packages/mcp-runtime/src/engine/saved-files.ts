import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The files a tool call stored, noted as they are saved.
 *
 * A tool that stores a file hands its owner a link into the panel in its result.
 * A caller that is not a person at a browser (REST) needs the area and the ref
 * to ask for the bytes itself, and the connectors' results must not change for
 * that. So the store tells the call it is running inside what it saved, and the
 * engine adds it to the result next to the data, never in it.
 *
 * It also tells the store which tool is saving, which is recorded with the file:
 * that is how a token limited to some tools is given the files of those tools.
 */
export interface SavedFile {
  readonly area: string;
  readonly ref: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  /** ISO 8601. */
  readonly expiresAt: string;
}

interface Collector {
  /** The connector's own name for the tool. */
  readonly tool: string;
  readonly files: SavedFile[];
}

const collector = new AsyncLocalStorage<Collector>();

/** Runs a tool, collecting what it saves into `into`. */
export function collectSavedFiles<T>(tool: string, into: SavedFile[], run: () => Promise<T>): Promise<T> {
  return collector.run({ tool, files: into }, run);
}

/** Called by the store when a file is saved. Does nothing outside a tool call. */
export function noteSavedFile(file: SavedFile): void {
  collector.getStore()?.files.push(file);
}

/** The tool that is saving, when a tool call is what asked. */
export function savingTool(): string | undefined {
  return collector.getStore()?.tool;
}
