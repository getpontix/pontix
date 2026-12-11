// Restarts the dev stack's `pontix` container when a connector's compiled output
// changes, so the engine loads the new code from the mounted `adapters/`.
//
// `docker compose watch` cannot do this itself: it skips every path the
// .dockerignore lists, and that file keeps `**/dist` out of the build context.
// Started by scripts/dev.sh next to `tsc --watch`; a burst of writes from one
// compilation becomes a single restart.
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const adapters = fileURLToPath(new URL("../adapters", import.meta.url));
const QUIET_MS = 1500;

let timer;
let running = false;
let again = false;

function restart() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  console.log("[dev] connector output changed: restarting pontix");
  const child = spawn(
    "docker",
    ["compose", "-f", "compose.yaml", "-f", "compose.dev.yaml", "restart", "pontix"],
    { cwd: root, stdio: "inherit" },
  );
  // A failed restart (docker missing, the container mid-rebuild) is reported
  // and the watcher keeps going: the next change tries again.
  child.on("error", (error) => {
    console.error(`[dev] could not run docker: ${error.message}`);
    done();
  });
  child.on("exit", (code) => {
    if (code !== 0) console.error(`[dev] restart failed (exit ${code}); save again to retry`);
    done();
  });
}

function done() {
  running = false;
  if (again) {
    again = false;
    restart();
  }
}

watch(adapters, { recursive: true }, (_event, file) => {
  if (file === null) return;
  const path = file.split("\\").join("/");
  if (!/^[^/]+\/dist\//.test(path)) return;
  clearTimeout(timer);
  timer = setTimeout(restart, QUIET_MS);
});

console.log("[dev] watching adapters/*/dist for changes");
