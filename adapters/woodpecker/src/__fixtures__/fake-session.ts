import { vi } from "vitest";
import { splitRepo } from "../repo-name.js";
import type { GetOptions, PostOptions, WoodpeckerSession } from "../session.js";
import { toRepoRef } from "../shapes.js";
import lookup from "./repo-lookup.json" with { type: "json" };

export const SERVER = "https://ci.example.test/";
export const TOKEN = "wp-token-0123456789abcdef";

export interface Call {
  readonly path: string;
  readonly options: GetOptions;
}

export interface PostCall {
  readonly path: string;
  readonly options: PostOptions;
}

/** What a route answers: a payload, or a function of the call, or an error to throw. */
export type Route = unknown | ((call: Call) => unknown);

/**
 * A session whose `get` answers from a table keyed by path, and records every call.
 * `repo` runs the real name check, so a tool that skips it would fail here too.
 */
export function fakeSession(routes: Readonly<Record<string, Route>>, overrides: Partial<WoodpeckerSession> = {}, postRoutes: Readonly<Record<string, Route>> = {}) {
  const calls: Call[] = [];
  const postCalls: PostCall[] = [];
  /** A write the test did not route fails loudly, so a tool that POSTs where it should not is caught. */
  const post = vi.fn(async (path: string, options: PostOptions): Promise<unknown> => {
    const call = { path, options };
    postCalls.push(call);
    if (!(path in postRoutes)) throw new Error(`No POST route for ${path}`);
    const route = postRoutes[path];
    const answer = typeof route === "function" ? (route as (call: PostCall) => unknown)(call) : route;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const get = vi.fn(async (path: string, options: GetOptions): Promise<unknown> => {
    const call = { path, options };
    calls.push(call);
    if (!(path in routes)) throw new Error(`No route for ${path}`);
    const route = routes[path];
    const answer = typeof route === "function" ? (route as (call: Call) => unknown)(call) : route;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const session = {
    serverUrl: SERVER,
    secrets: [TOKEN],
    get,
    post,
    async repo(fullName: string) {
      splitRepo(fullName);
      return toRepoRef(lookup);
    },
    async healthcheck() {},
    async close() {},
    ...overrides,
  } as WoodpeckerSession;
  return { session, calls, get, post, postCalls };
}

/** `data` the way Go encodes a byte slice, in an entry of the shape the log endpoint answers. */
export function logEntries(lines: readonly string[], type = 0): unknown[] {
  return lines.map((line, index) => ({ id: index, step_id: 101, time: index, line: index, data: Buffer.from(line).toString("base64"), type }));
}
