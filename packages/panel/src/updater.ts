import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { CliInstall, PanelModule } from "./modules.js";
import { OFFICIAL_PACKAGE, compareVersions, type OfficialConnector, type UpdateChecker } from "./updates.js";

/**
 * Applies a connector update by running a package manager.
 *
 * Everything that reaches the command line is derived here, never taken from a
 * request: the package name is checked against the official pattern, the version
 * is the registry's own `latest` re-validated as a release, and the directory is
 * the one `pontix inspect` reported. Arguments go to `execFile` as an array, so
 * no shell ever reads them.
 */

const TIMEOUT_MS = 180_000;
const TAIL_LINES = 20;
const TAIL_CHARS = 4_000;

export interface RunOptions {
  readonly cwd?: string;
  readonly timeout: number;
}

/** What a finished command printed. Rejects when it exits non-zero. */
export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: RunOptions,
) => Promise<{ stdout: string; stderr: string }>;

/** The real runner. Tests inject their own so no package manager ever runs. */
export const runCommand: CommandRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { ...options, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ stdout, stderr });
        return;
      }
      reject(Object.assign(error, { stdout, stderr }));
    });
  });

/** A command the panel is about to run, and how it reads to a person. */
export interface UpdatePlan {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly display: string;
}

export type UpdateRefusal =
  | "no_package"
  | "not_npm_install"
  | "container"
  | "no_update"
  | "yarn_unsupported"
  | "install_root_unknown";

export type Planned =
  | { readonly ok: true; readonly plan: UpdatePlan; readonly from: string; readonly to: string }
  | { readonly ok: false; readonly error: UpdateRefusal; readonly message: string };

export type PlannedInstall =
  | { readonly ok: true; readonly plan: UpdatePlan; readonly version: string }
  | { readonly ok: false; readonly error: UpdateRefusal; readonly message: string };

export type InstallOutcome =
  | { readonly ok: true; readonly version: string; readonly command: string }
  | { readonly ok: false; readonly status: 409 | 502; readonly error: string; readonly message: string; readonly output?: string };

export type UpdateOutcome =
  | { readonly ok: true; readonly from: string; readonly to: string; readonly command: string }
  | { readonly ok: false; readonly status: 409 | 502; readonly error: string; readonly message: string; readonly output?: string };

export interface UpdaterOptions {
  readonly checker: UpdateChecker | null;
  readonly container: boolean;
  readonly run?: CommandRunner;
}

export class Updater {
  readonly #checker: UpdateChecker | null;
  readonly #container: boolean;
  readonly #run: CommandRunner;
  readonly #inFlight = new Set<string>();
  /** Asked once, lazily: `npm prefix -g` costs a process and never changes. */
  #globalModules: Promise<string | null> | undefined;

  constructor(options: UpdaterOptions) {
    this.#checker = options.checker;
    this.#container = options.container;
    this.#run = options.run ?? runCommand;
  }

  /**
   * Decides what, if anything, would update this module. Touches nothing but
   * the registry cache and `npm prefix -g`; the single-flight guard is `apply`'s.
   */
  async plan(module: PanelModule): Promise<Planned> {
    if (this.#container) {
      return refuse("container", "This panel runs in a container: rebuild the image to update.");
    }
    if (module.install !== "npm") {
      return refuse("not_npm_install", "This connector is not an npm install; update it from its repository.");
    }
    const { package: name, version, installRoot } = module;
    if (
      name === undefined ||
      !OFFICIAL_PACKAGE.test(name) ||
      version === undefined ||
      installRoot === undefined
    ) {
      return refuse("no_package", "Pontix cannot tell where this connector is installed.");
    }

    const latest = this.#checker === null ? null : await this.#checker.latest(name);
    // `latest` has already passed the registry client's release check; the
    // comparison re-validates both ends as semver before either reaches an argv.
    const order = latest === null ? null : compareVersions(version, latest);
    if (latest === null || order === null || order >= 0) {
      return refuse("no_update", "There is no newer version to install.");
    }

    const command = await this.#command(name, latest, installRoot, "Update");
    return command.ok
      ? planned(command.plan, { from: version, to: latest })
      : refuse(command.error, command.message);
  }

  /**
   * Decides how an official connector that is not installed would be added.
   *
   * It goes beside the CLI, because adapters are resolved from the CLI's own
   * location: that directory and package manager are what `cli` carries, as
   * `pontix inspect` reported them. The version is the one the registry listing
   * already validated as a release, re-checked as semver before it reaches an
   * argv; nothing here comes from a request.
   */
  async planInstall(
    connector: Pick<OfficialConnector, "package" | "version">,
    cli: CliInstall | undefined,
  ): Promise<PlannedInstall> {
    if (this.#container) {
      return refuse("container", "This panel runs in a container: pull the new image to get new connectors.");
    }
    if (!OFFICIAL_PACKAGE.test(connector.package) || compareVersions(connector.version, connector.version) === null) {
      return refuse("no_package", "Only official connectors published as a release can be installed.");
    }
    const target = `${connector.package}@${connector.version}`;
    if (cli === undefined || cli.install !== "npm" || cli.installRoot === undefined) {
      return refuse(
        "not_npm_install",
        cli?.install === "checkout"
          ? `Pontix runs from a checkout of its repository, so nothing was installed. Add it by hand: pnpm add ${target}`
          : `Could not tell how Pontix was installed, so nothing was run. Add it by hand: npm install ${target}`,
      );
    }
    const command = await this.#command(connector.package, connector.version, cli.installRoot, "Install");
    return command.ok ? { ok: true, plan: command.plan, version: connector.version } : refuse(command.error, command.message);
  }

  /**
   * The package manager invocation for `name@version` against a root, chosen by
   * its lockfile. Shared by updates and installs so both pick the same tool.
   */
  async #command(
    name: string,
    version: string,
    installRoot: string,
    verb: "Update" | "Install",
  ): Promise<{ ok: true; plan: UpdatePlan } | { ok: false; error: UpdateRefusal; message: string }> {
    const target = `${name}@${version}`;
    const found = (plan: UpdatePlan) => ({ ok: true as const, plan });
    const no = (error: UpdateRefusal, message: string) => ({ ok: false as const, error, message });

    if (existsSync(join(installRoot, "pnpm-lock.yaml"))) {
      const args = ["add", target];
      return found({ file: "pnpm", args, cwd: installRoot, display: `pnpm ${args.join(" ")}` });
    }
    if (existsSync(join(installRoot, "yarn.lock"))) {
      return no("yarn_unsupported", `${verb} with yarn: yarn add ${target}`);
    }

    if (await this.#isGlobal(installRoot)) {
      const args = ["install", "--global", "--no-audit", "--no-fund", target];
      return found({ file: "npm", args, display: `npm ${args.join(" ")}` });
    }
    // A local `npm install` is only safe inside a project: run in a directory
    // without package.json (a global lib directory npm could not identify, for
    // one) it would write a manifest there and prune everything it does not
    // list, npm itself included. Not knowing where we are means not running.
    if (!existsSync(join(installRoot, "package.json"))) {
      return no(
        "install_root_unknown",
        `Could not tell how ${name} was installed, so nothing was run. ${verb} it by hand: npm install --global ${target} for a global install, or npm install ${target} in its project.`,
      );
    }
    const args = ["install", "--no-audit", "--no-fund", target];
    return found({ file: "npm", args, cwd: installRoot, display: `npm ${args.join(" ")}` });
  }

  /** Runs a plan, one per module at a time. */
  async apply(id: string, planned: Extract<Planned, { ok: true }>): Promise<UpdateOutcome> {
    const { plan, from, to } = planned;
    const outcome = await this.#execute(`update:${id}`, plan, "update");
    return outcome.ok ? { ok: true, from, to, command: plan.display } : outcome;
  }

  /** Runs an install plan; one per connector at a time, independent of updates. */
  async applyInstall(id: string, planned: Extract<PlannedInstall, { ok: true }>): Promise<InstallOutcome> {
    const outcome = await this.#execute(`install:${id}`, planned.plan, "install");
    return outcome.ok ? { ok: true, version: planned.version, command: planned.plan.display } : outcome;
  }

  async #execute(
    key: string,
    plan: UpdatePlan,
    what: "update" | "install",
  ): Promise<{ ok: true } | Extract<UpdateOutcome, { ok: false }>> {
    // Checked and taken with no await between, so two requests cannot both pass.
    if (this.#inFlight.has(key)) {
      return {
        ok: false,
        status: 409,
        error: `${what}_in_progress`,
        message: `${what === "update" ? "An update of" : "An install of"} this connector is already running.`,
      };
    }
    this.#inFlight.add(key);
    try {
      await this.#run(plan.file, plan.args, {
        timeout: TIMEOUT_MS,
        ...(plan.cwd === undefined ? {} : { cwd: plan.cwd }),
      });
      return { ok: true };
    } catch (error: unknown) {
      return {
        ok: false,
        status: 502,
        error: `${what}_failed`,
        message: `${plan.display} did not finish.`,
        output: failureTail(error),
      };
    } finally {
      this.#inFlight.delete(key);
    }
  }

  /** Drops the cached registry answer for a package that was just updated. */
  forget(packageName: string): void {
    this.#checker?.forget(packageName);
  }

  async #isGlobal(installRoot: string): Promise<boolean> {
    this.#globalModules ??= this.#askGlobalModules();
    const globalModules = await this.#globalModules;
    if (globalModules === null) return false;
    try {
      return realpathSync(join(installRoot, "node_modules")) === realpathSync(globalModules);
    } catch {
      return false;
    }
  }

  async #askGlobalModules(): Promise<string | null> {
    try {
      const { stdout } = await this.#run("npm", ["prefix", "-g"], { timeout: 15_000 });
      const prefix = stdout.trim();
      if (prefix === "") return null;
      return process.platform === "win32" ? join(prefix, "node_modules") : join(prefix, "lib", "node_modules");
    } catch {
      // Unknown: `plan` then runs a local install only inside a project
      // (package.json present) and refuses anywhere else. Asked again next time.
      this.#globalModules = undefined;
      return null;
    }
  }
}

function refuse(error: UpdateRefusal, message: string): { readonly ok: false; readonly error: UpdateRefusal; readonly message: string } {
  return { ok: false, error, message };
}

function planned(plan: UpdatePlan, ran: { from: string; to: string }): Planned {
  return { ok: true, plan, ...ran };
}

/**
 * The end of what a failed command printed: stderr, or stdout when stderr is
 * empty, and the error's own message when neither is. Only what the command
 * wrote — never the environment it ran in.
 */
export function failureTail(error: unknown): string {
  const { stdout, stderr, killed, message } = error as {
    stdout?: unknown;
    stderr?: unknown;
    killed?: unknown;
    message?: unknown;
  };
  const text = [stderr, stdout].find((value) => typeof value === "string" && value.trim() !== "");
  const raw =
    typeof text === "string"
      ? text
      : killed === true
        ? "The command timed out."
        : typeof message === "string"
          ? message
          : "";
  const lines = raw.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
  return lines.length > TAIL_CHARS ? lines.slice(-TAIL_CHARS) : lines;
}
