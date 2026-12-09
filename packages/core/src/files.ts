import { PontixError } from "./errors.js";

/**
 * What a connector gets back for a file it handed over.
 *
 * There is deliberately no path in here. Where the bytes live is the host's
 * business (and will move: a folder the owner picks is the plan), so the only
 * things a connector can do with a stored file are name it, size it and give
 * its link to a person.
 */
export interface StoredFile {
  /** Opaque, unguessable. Identifies the file within this connector's area. */
  readonly ref: string;
  /** What to show the person: the sender's name, cleaned. Never used as a path. */
  readonly name: string;
  readonly mimeType: string;
  /** Bytes actually stored. */
  readonly size: number;
  /** After this the file is deleted and the link stops working. */
  readonly expiresAt: Date;
  /**
   * Where the owner collects it, behind the panel's sign-in. Safe to put in a
   * tool result: it carries no credential, only the unguessable `ref`.
   */
  readonly url: string;
}

export interface FileSaveInput {
  /** As the sender called it. Sanitized before it is kept or shown. */
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array | AsyncIterable<Uint8Array>;
  /**
   * The size, when the source states it up front. A known size over the cap is
   * refused before a single byte is read; an unknown or understated one is
   * caught while streaming.
   */
  readonly size?: number;
}

/**
 * Per-connector file storage, handed to an adapter as `AdapterContext.files`.
 *
 * Each connector (and account) has an area of its own: it cannot name, read or
 * overwrite another's files, because it never names a file at all. What it
 * saves it can only hand over; what it can read back is only the owner's
 * uploads to its own area (`list`, `open`), by an opaque `ref` it was given.
 */
export interface FileStore {
  /**
   * Stores one file and returns how to collect it.
   *
   * @throws FileTooLargeError past the configured cap; nothing is kept.
   * @throws FileStoreFullError when the whole store is at its cap
   *   (`PONTIX_FILES_MAX_TOTAL_BYTES`) even after expired files were swept;
   *   nothing is kept. Code `invalid_input`: do not retry in a loop.
   * @throws PontixError `not_supported` where this process does not serve files
   *   (`pontix check`, `pontix capture`).
   * @throws PontixError `invalid_input` when the server's file settings
   *   (`PONTIX_FILES_*`, `PONTIX_PANEL_PUBLIC_URL`) are malformed, when the
   *   area cannot be named, or when the store cannot be prepared (including
   *   a directory that cannot be created, such as a permission error).
   * @throws PontixError `upstream_unavailable` in the practically impossible
   *   case that no free name could be allocated after several attempts;
   *   nothing is kept and saving again can succeed.
   *
   * Whatever it throws, an `AsyncIterable` source that was not read to its end
   * is closed (its `return()` is called), so a refused save leaves no upstream
   * download open.
   */
  save(input: FileSaveInput): Promise<StoredFile>;

  /**
   * The files the owner uploaded into this connector's area from the panel,
   * oldest first. Read-only, and only this area's: another connector's (or
   * another account's) uploads are not visible here, and neither are the files
   * this connector saved itself (it has their links already).
   *
   * An upload does not expire; it stays until the owner deletes it, so a
   * listing is the current state and can change between two calls.
   *
   * @throws PontixError `not_supported` where this process does not serve files
   *   (`pontix check`, `pontix capture`).
   * @throws PontixError `invalid_input` when the server's file settings are
   *   malformed or the area cannot be named.
   */
  list(): Promise<readonly UploadedFile[]>;

  /**
   * Opens one of this area's uploads for reading, by the `ref` that `list()`
   * gave. The bytes stream, so a large file is never held in memory whole; read
   * them to the end, or call `return()` on the iterator to let go early.
   * Iterating `bytes` can itself throw `PontixError` `invalid_input` if the
   * owner deleted the upload after it was opened (the file is gone mid-read);
   * list again rather than retrying.
   *
   * @throws PontixError `invalid_input` when there is no such upload in this
   *   area: a ref that is malformed, unknown, belongs to another area, or was
   *   deleted by the owner since it was listed. Not retryable as it stands:
   *   list again.
   * @throws PontixError `not_supported` and `invalid_input` for the same
   *   reasons as `list()`.
   */
  open(ref: string): Promise<UploadedFileContent>;
}

/**
 * A file the owner put in a connector's area. Like `StoredFile`, it has no path:
 * where it lives is the host's business.
 */
export interface UploadedFile {
  /** Opaque. Identifies the upload within this connector's area. */
  readonly ref: string;
  /** What the owner's file was called, cleaned. A label, never a path. */
  readonly name: string;
  /** As the owner's browser reported it. Not verified: treat it as a hint. */
  readonly mimeType: string;
  /** Bytes on disk. */
  readonly size: number;
  readonly uploadedAt: Date;
}

/** One opened upload: its description and its bytes. */
export interface UploadedFileContent {
  readonly file: UploadedFile;
  readonly bytes: AsyncIterable<Uint8Array>;
}

/**
 * The file is bigger than the operator allows (`PONTIX_FILES_MAX_BYTES`).
 *
 * Code `invalid_input`: retrying the same file cannot succeed, and the message
 * names the limit so a connector can pass it on to the person.
 */
export class FileTooLargeError extends PontixError {
  readonly maxBytes: number;

  constructor(maxBytes: number, options: { adapterId?: string } = {}) {
    super("invalid_input", `The file is larger than the ${maxBytes}-byte limit this server allows for stored files.`, options);
    this.name = "FileTooLargeError";
    this.maxBytes = maxBytes;
  }
}

/**
 * The store as a whole is full (`PONTIX_FILES_MAX_TOTAL_BYTES`), even after
 * what is past retention was deleted.
 *
 * Code `invalid_input`, like `FileTooLargeError`: saving again right away
 * cannot succeed, and a connector (or a model driving it) that retries in a
 * loop gains nothing. Space comes back as stored files expire. The message
 * names the variable so the owner knows what to raise.
 */
export class FileStoreFullError extends PontixError {
  readonly maxTotalBytes: number;

  constructor(maxTotalBytes: number, options: { adapterId?: string } = {}) {
    super(
      "invalid_input",
      `The file store is full (${maxTotalBytes}-byte limit, PONTIX_FILES_MAX_TOTAL_BYTES). Stored files are deleted when they expire.`,
      options,
    );
    this.name = "FileStoreFullError";
    this.maxTotalBytes = maxTotalBytes;
  }
}
