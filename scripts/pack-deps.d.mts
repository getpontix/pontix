export const MANIFEST_FILE: string;
export const FORMAT: number;

export interface ClosureEntry {
  name: string;
  version: string;
  integrity: string;
  tarball?: string;
  os?: string[];
  cpu?: string[];
  libc?: string[];
  dependencies: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export interface Closure {
  direct: Record<string, string>;
  dependencies: ClosureEntry[];
}

export function isPlainRegistryVersion(version: unknown): boolean;
export function closureFor(lock: unknown, importer: string): Closure;
export function buildManifest(options: { lockfileText: string; directory: string; repoRoot: string }): string;
