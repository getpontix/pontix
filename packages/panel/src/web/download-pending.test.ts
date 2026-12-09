import { describe, expect, it } from "vitest";
import { downloadStored, takePendingDownload } from "./download.js";

const REF = "a".repeat(32);

describe("takePendingDownload", () => {
  it("clears the fragment as it reads it, so an overlapping load finds nothing", async () => {
    let hash = `#download=telegram/${REF}`;
    const read = () => hash;
    const clear = () => {
      hash = "";
    };
    let fetches = 0;
    const slow = (async () => {
      fetches += 1;
      await new Promise<void>((done) => setTimeout(done, 5));
      return new Response("x", { status: 200 });
    }) as unknown as typeof fetch;

    // What `runPendingDownload` does, twice, while the first fetch is in flight.
    const run = async () => {
      const target = takePendingDownload(read, clear);
      if (target !== null) await downloadStored(target, () => undefined, slow);
    };
    await Promise.all([run(), run()]);

    expect(fetches).toBe(1);
    expect(hash).toBe("");
  });

  it("leaves an unrelated fragment alone", () => {
    let cleared = false;
    expect(takePendingDownload(() => "#other", () => (cleared = true))).toBeNull();
    expect(cleared).toBe(false);
  });
});
