import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { ID, type PanelConfig } from "./config.js";

const run = promisify(execFile);

/** What the panel shows for one module. Never a credential value. */
export interface PanelModule {
  readonly id: string;
  readonly displayName: string;
  readonly homepage: string;
  readonly sourceKind: string;
  readonly category: string;
  /** Absent when no live account has confirmed this connector's field names. */
  readonly verifiedAt?: string;
  readonly enabled: boolean;
  /** True when every required variable this module declares is present. */
  readonly configured: boolean;
  readonly credentials: readonly {
    env: string;
    name: string;
    required: boolean;
    secret: boolean;
    set: boolean;
    /** True when the value lives in the panel's store rather than the environment. */
    storedHere?: boolean;
  }[];
  readonly tools: readonly {
    name: string;
    readOnly: boolean;
    /**
     * The adapter's own words, written for a model.
     *
     * Shown here as the adapter wrote it, in English, even when the panel is in
     * another language: it is the tool's contract with a model and not the
     * panel's copy to translate. The panel shortens it for the table and keeps
     * the whole thing on hover.
     */
    description: string;
    /**
     * The same thing per locale, when the adapter wrote it.
     *
     * A missing locale falls back to `description`: an English sentence beats a
     * blank cell, and the panel is not the place to invent a translation.
     */
    descriptions?: Readonly<Record<string, string>>;
    /** Kinds of other people's data this tool can return, when it can. */
    thirdPartyData?: readonly string[];
  }[];
}

interface InspectOutput {
  readonly modules: readonly {
    id: string;
    displayName: string;
    homepage: string;
    sourceKind: string;
    category: string;
    verifiedAt?: string;
    credentials: readonly {
      name: string;
      env: string;
      required: boolean;
      secret: boolean;
    }[];
    tools: readonly {
      name: string;
      readOnly: boolean;
      description: string;
      descriptions?: Readonly<Record<string, string>>;
      thirdPartyData?: readonly string[];
    }[];
  }[];
}

export interface Sources {
  /** The `conduit` executable. Its `inspect` output is the contract we read. */
  readonly cli: string;
  /** The environment file `conduit serve` will be given, read for presence only. */
  readonly envFile: string;
  /** Where a server run publishes what it did. */
  readonly statusFile: string;
  /** Connector artwork, supplied by whoever runs the panel. */
  readonly iconDir: string;
}

/**
 * Lists the installed modules and what each still needs.
 *
 * The panel asks the CLI rather than importing adapters, and that is a security
 * choice before it is a tidiness one: adapters are third-party packages, and the
 * panel is the component exposed to a network. It should never load their code.
 * `conduit inspect` starts nothing and touches no credential.
 */
export async function listModules(
  config: PanelConfig,
  sources: Sources,
  /** Consulted before the environment file, matching what the server does. */
  store?: { fieldsFor(module: string): string[] },
): Promise<PanelModule[]> {
  const { stdout } = await run(sources.cli, ["inspect"], { timeout: 15_000 });
  const parsed = JSON.parse(stdout) as InspectOutput;
  const present = readPresentKeys(sources.envFile);
  const enabled = new Set(config.enabled);

  return parsed.modules
    .filter((module) => ID.test(module.id))
    .map((module) => {
      const stored = new Set(store?.fieldsFor(module.id) ?? []);
      const credentials = module.credentials.map((field) => ({
        ...field,
        // Either source counts as set, and which one is worth saying: a value
        // in the store is changed here, one in the environment is not.
        set: stored.has(field.name) || present.has(field.env),
        ...(stored.has(field.name) ? { storedHere: true } : {}),
      }));
      return {
        id: module.id,
        displayName: module.displayName,
        homepage: module.homepage,
        sourceKind: module.sourceKind,
        category: module.category,
        ...(module.verifiedAt === undefined ? {} : { verifiedAt: module.verifiedAt }),
        enabled: enabled.has(module.id),
        configured: credentials.every((field) => !field.required || field.set),
        credentials,
        tools: module.tools,
      };
    });
}

/**
 * The names of the variables that have a non-empty value.
 *
 * Names only, never values: the panel reports whether a password is set and
 * nothing more, so a compromised panel leaks the shape of a setup rather than
 * the accounts behind it.
 */
function readPresentKeys(envFile: string): Set<string> {
  const present = new Set<string>();
  if (!existsSync(envFile)) return present;

  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    if (trimmed.slice(separator + 1).trim() !== "") present.add(trimmed.slice(0, separator).trim());
  }
  return present;
}
