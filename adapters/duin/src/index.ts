import { defineAdapter } from "@conduit/core";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type DuinSession } from "./session.js";
import { listPlans } from "./tools/list-plans.js";
import { listWorkouts } from "./tools/list-workouts.js";
import { searchActivities } from "./tools/search-activities.js";

/**
 * DUIN connector. `adapters/playtomic` is the worked example.
 *
 * DUIN publishes no API. Its app is a NetPulse white label and the training
 * data comes from eGym, so this adapter talks to the endpoints those two
 * backends serve the app, on behalf of the member who owns the account,
 * read-only and rate limited. They are undocumented and change without notice.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<DuinSession>({
  id: ADAPTER_ID,
  displayName: "DUIN",
  // DUIN's own site. The company behind it is Duet Spa & Sports, SL, which is
  // why the API host is `duetsport.netpulse.com` and not something called duin.
  homepage: "https://www.duinclub.com",
  sourceKind: "private_api",
  // `AdapterCategory` has no gym or fitness member; playtomic files itself under
  // `sport` for the same reason.
  category: "sport",
  country: "ES",
  // No `verifiedAt`, deliberately. It is a claim that `conduit capture duin`
  // confirmed the field names against a live account, and that has not been run.
  credentials: {
    fields: [
      {
        name: "email",
        env: "CONDUIT_DUIN_EMAIL",
        description: "Email of your own My DUIN account",
        secret: false,
        required: true,
      },
      {
        name: "password",
        env: "CONDUIT_DUIN_PASSWORD",
        description: "Password of your own My DUIN account",
        secret: true,
        required: true,
      },
      {
        // Two overrides because the service is two hosts, and a stub has to
        // stand in for each. Declared rather than read from process.env, because
        // an adapter must only see the environment it asked for.
        name: "baseUrl",
        env: "CONDUIT_DUIN_BASE_URL",
        description:
          "Override the NetPulse base URL (login, profile, the eGym token). Testing only — it decides which host your credentials are sent to.",
        secret: false,
        required: false,
      },
      {
        name: "egymBaseUrl",
        env: "CONDUIT_DUIN_EGYM_BASE_URL",
        description:
          "Override the eGym mwa-api base URL (catalogue, plans, workouts). Testing only — it decides which host your access token is sent to.",
        secret: false,
        required: false,
      },
    ],
  },
  tools: [listWorkouts, listPlans, searchActivities],
  createSession,
});
