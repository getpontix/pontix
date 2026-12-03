import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type DuinSession } from "./session.js";
import { addPlanExercise } from "./tools/add-plan-exercise.js";
import { getPlan } from "./tools/get-plan.js";
import { listPlans } from "./tools/list-plans.js";
import { listWorkouts } from "./tools/list-workouts.js";
import { removePlanExercise } from "./tools/remove-plan-exercise.js";
import { searchActivities } from "./tools/search-activities.js";
import { setPlanExerciseSets } from "./tools/set-plan-exercise-sets.js";

/**
 * DUIN connector. `adapters/wallapop` is the worked example.
 *
 * DUIN publishes no API. Its app is a NetPulse white label and the training
 * data comes from eGym, so this adapter talks to the endpoints those two
 * backends serve the app, on behalf of the member who owns the account,
 * rate limited. Reading is the rule; the only writes are the three plan-edit
 * tools, which rewrite one of the member's own plans and say so. The endpoints
 * are undocumented and change without notice.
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
  // `AdapterCategory` has no gym or fitness member, so it files under `sport`.
  category: "sport",
  country: "ES",
  // The data surfaces (`list_workouts`, `list_plans`, `get_plan`, `search_activities`)
  // and the opt-ins healthcheck were captured live on 2026-11-17, from one
  // account at one gym, and the mappers and fixtures follow those responses.
  // The two sign-in responses (NetPulse login, eGym token) come from earlier
  // capture notes, not from that run.
  verifiedAt: "2026-11-17",
  credentials: {
    fields: [
      {
        name: "email",
        env: "PONTIX_DUIN_EMAIL",
        description: "Email of your own My DUIN account",
        secret: false,
        required: true,
      },
      {
        name: "password",
        env: "PONTIX_DUIN_PASSWORD",
        description: "Password of your own My DUIN account",
        secret: true,
        required: true,
      },
      {
        // Two overrides because the service is two hosts, and a stub has to
        // stand in for each. Declared rather than read from process.env, because
        // an adapter must only see the environment it asked for.
        name: "baseUrl",
        env: "PONTIX_DUIN_BASE_URL",
        description:
          "Override the NetPulse base URL (login, profile, the eGym token). Testing only — it decides which host your credentials are sent to.",
        secret: false,
        required: false,
        testOnly: true,
      },
      {
        name: "egymBaseUrl",
        env: "PONTIX_DUIN_EGYM_BASE_URL",
        description:
          "Override the eGym mwa-api base URL (catalogue, plans, workouts). Testing only — it decides which host your access token is sent to.",
        secret: false,
        required: false,
        testOnly: true,
      },
    ],
  },
  tools: [
    listWorkouts,
    listPlans,
    getPlan,
    searchActivities,
    addPlanExercise,
    removePlanExercise,
    setPlanExerciseSets,
  ],
  createSession,
});
