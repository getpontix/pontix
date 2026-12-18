import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type WoodpeckerSession } from "./session.js";
import { getPipeline } from "./tools/get-pipeline.js";
import { listPipelines } from "./tools/list-pipelines.js";
import { listRepos } from "./tools/list-repos.js";
import { restartPipeline } from "./tools/restart-pipeline.js";
import { whyFailedTool } from "./tools/why-failed.js";

/**
 * Woodpecker CI connector, for a server the person hosts: four read-only tools
 * and one write, `restart_pipeline`, which is off until the operator allows it.
 *
 * Woodpecker has a documented REST API, and it is what its own web UI uses, so
 * this is an official source. It has no read-only token: a Woodpecker token is
 * the whole account, so the connector sends GET requests, plus the one POST of
 * the restart tool, and the README says what that does and does not protect.
 *
 * The server's address is the person's own (`kind: "serverUrl"`), and the token
 * is obtained by signing in to that server in the Pontix browser. Core checks the
 * address and sends the token nowhere else.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<WoodpeckerSession>({
  id: ADAPTER_ID,
  displayName: "Woodpecker CI",
  homepage: "https://woodpecker-ci.org",
  sourceKind: "official_api",
  category: "developer",
  // Field names and endpoints are read from the Woodpecker v3.21.0 source. No one has run this against a live server yet
  // (issue #59 asks for that check), so there is no `verifiedAt`: it is set only by a real run, and never before one.
  credentials: {
    fields: [
      {
        name: "serverUrl",
        env: "PONTIX_WOODPECKER_SERVER_URL",
        description: "Address of your Woodpecker server, for example https://ci.example.com (a sub-path such as https://example.com/ci is fine). https only.",
        secret: false,
        required: true,
        kind: "serverUrl",
      },
      {
        name: "token",
        env: "PONTIX_WOODPECKER_TOKEN",
        description:
          "Your Woodpecker personal token. Obtain it by signing in with the browser: `pontix login woodpecker`. A Woodpecker token has no scopes: it can do everything your account can.",
        secret: true,
        required: true,
        // Signing in stores it; the panel offers no box to paste one into.
        setBy: "login",
      },
    ],
  },
  // The "CLI and API" page of the web UI asks the server for the token itself when it opens (`POST /api/user/token`, which
  // returns it as plain text and does not reset it), so the person only signs in and Pontix listens for that one answer.
  browserLogin: {
    startUrl: { from: "serverUrl", path: "/user/cli-and-api" },
    capture: { method: "POST", path: "/api/user/token", body: "text", into: "token" },
  },
  tools: [listRepos, listPipelines, getPipeline, whyFailedTool, restartPipeline],
  createSession,
});
