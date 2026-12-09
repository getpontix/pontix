import { inflateRawSync } from "node:zlib";
import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";

/**
 * A minimal ZIP reader, because Renfe publishes its timetable as one and an
 * adapter may depend on nothing but `@pontix/core`. `node:zlib` is part of
 * Node, not a dependency, and does the only hard part (raw DEFLATE).
 *
 * It reads the central directory, so it never has to scan the archive, and it
 * extracts only the entries asked for. It refuses what a timetable never
 * needs: encryption, ZIP64 and compression methods other than stored and
 * DEFLATE. Every output is capped, so a hostile archive cannot inflate into
 * the operator's memory.
 */

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
/** The end record is 22 bytes plus a comment of at most 65535. */
const MAX_END_SEARCH = 22 + 0xffff;

interface Entry {
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

function broken(detail: string): PontixError {
  return new PontixError("upstream_changed", `The timetable archive is not a ZIP this connector can read: ${detail}`, {
    adapterId: ADAPTER_ID,
  });
}

function findEnd(zip: Buffer): number {
  const floor = Math.max(0, zip.length - MAX_END_SEARCH);
  for (let at = zip.length - 22; at >= floor; at -= 1) {
    if (zip.readUInt32LE(at) === END_OF_CENTRAL_DIRECTORY) return at;
  }
  throw broken("no end of central directory");
}

function readDirectory(zip: Buffer): Map<string, Entry> {
  if (zip.length < 22) throw broken("too short");
  const end = findEnd(zip);
  const count = zip.readUInt16LE(end + 10);
  const directoryOffset = zip.readUInt32LE(end + 16);
  if (count === 0xffff || directoryOffset === 0xffffffff) throw broken("ZIP64 is not supported");

  const entries = new Map<string, Entry>();
  let at = directoryOffset;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== CENTRAL_ENTRY) throw broken("bad central directory");
    const flags = zip.readUInt16LE(at + 8);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if ((flags & 1) !== 0) throw broken("an entry is encrypted");
    entries.set(name, {
      method: zip.readUInt16LE(at + 10),
      compressedSize: zip.readUInt32LE(at + 20),
      uncompressedSize: zip.readUInt32LE(at + 24),
      localHeaderOffset: zip.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** What `readZipText` gets for a file the archive does not have: nothing, not an error. */
export function readZipText(zip: Buffer, names: readonly string[], maxBytes: number): Map<string, string> {
  const directory = readDirectory(zip);
  const out = new Map<string, string>();

  for (const name of names) {
    const entry = directory.get(name);
    if (entry === undefined) continue;
    if (entry.uncompressedSize > maxBytes) throw broken(`${name} is larger than ${maxBytes} bytes`);

    const at = entry.localHeaderOffset;
    if (at + 30 > zip.length || zip.readUInt32LE(at) !== LOCAL_HEADER) throw broken(`bad local header for ${name}`);
    // The local header repeats the name and extra field with lengths of its own.
    const dataStart = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
    const data = zip.subarray(dataStart, dataStart + entry.compressedSize);
    if (data.length !== entry.compressedSize) throw broken(`${name} is truncated`);

    if (entry.method === 0) {
      out.set(name, data.toString("utf8"));
    } else if (entry.method === 8) {
      try {
        out.set(name, inflateRawSync(data, { maxOutputLength: maxBytes }).toString("utf8"));
      } catch (cause) {
        throw new PontixError("upstream_changed", `${name} in the timetable archive could not be inflated`, {
          adapterId: ADAPTER_ID,
          cause,
        });
      }
    } else {
      throw broken(`${name} uses compression method ${entry.method}`);
    }
  }
  return out;
}
