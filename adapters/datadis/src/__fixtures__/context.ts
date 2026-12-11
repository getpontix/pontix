import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { vi } from "vitest";

/** A context with the given credentials, for a test; the limiter is fast enough never to slow one down. */
export function context(credentials: Record<string, string> = { nif: "12345678Z", password: "hunter2" }): AdapterContext {
  return {
    credentials: Object.freeze({ ...credentials }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: {
      save: () => Promise.reject(new Error("no file store in this test")),
      list: () => Promise.reject(new Error("no file store in this test")),
      open: () => Promise.reject(new Error("no file store in this test")),
    },
  };
}
