import { describe, expect, it } from "vitest";
import adapter from "./index.js";

/**
 * What the manifest claims is what a catalogue, the panel and `conduit inspect`
 * will repeat to people, so each claim here is one somebody could silently get
 * wrong while every other test stayed green.
 */
describe("the Google Calendar manifest", () => {
  it("is named for the service, because the id becomes the tool prefix", () => {
    // `google-calendar` would give `google-calendar_create_event`: a hyphen and
    // an underscore in one name. `calendar` would squat a generic noun.
    expect(adapter.id).toBe("gcal");
    expect(adapter.displayName).toBe("Google Calendar");
  });

  it("is an official API in the calendar category, and national nowhere", () => {
    expect(adapter.sourceKind).toBe("official_api");
    expect(adapter.category).toBe("calendar");
    // Absent is the answer: Google Calendar is not a national service.
    expect(adapter.country).toBeUndefined();
  });

  it("was verified against a live account on 2026-11-11", () => {
    // Earned by a capture run that day, not assumed: see `__fixtures__/README.md`.
    expect(adapter.verifiedAt).toBe("2026-11-11");
  });

  it("asks for exactly three credentials, and every one is required", () => {
    expect(
      adapter.credentials.fields.map(({ name, env, secret, required }) => ({ name, env, secret, required })),
    ).toEqual([
      { name: "clientId", env: "CONDUIT_GCAL_CLIENT_ID", secret: false, required: true },
      { name: "clientSecret", env: "CONDUIT_GCAL_CLIENT_SECRET", secret: true, required: true },
      { name: "refreshToken", env: "CONDUIT_GCAL_REFRESH_TOKEN", secret: true, required: true },
    ]);
  });

  describe("its OAuth declaration", () => {
    const oauth = adapter.oauth;

    it("points at Google's endpoints and asks for the least scope that can list and create events", () => {
      expect(oauth?.authorizationUrl).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      expect(oauth?.tokenUrl).toBe("https://oauth2.googleapis.com/token");
      // `calendarList.list` is deliberately out of reach of this scope.
      expect(oauth?.scopes).toEqual(["https://www.googleapis.com/auth/calendar.events"]);
    });

    it("names only credential fields the manifest actually declares", () => {
      // A field name that drifts from `credentials.fields` would send the
      // refresh token nowhere, and nothing else would notice.
      const declared = adapter.credentials.fields.map((field) => field.name);
      expect(oauth).toBeDefined();
      expect(declared).toContain(oauth?.clientIdField);
      expect(declared).toContain(oauth?.clientSecretField);
      expect(declared).toContain(oauth?.refreshTokenField);
    });

    it("writes the refresh token into a secret field and keeps the client id public", () => {
      const byName = new Map(adapter.credentials.fields.map((field) => [field.name, field]));
      expect(byName.get(oauth?.refreshTokenField ?? "")?.secret).toBe(true);
      expect(byName.get(oauth?.clientIdField ?? "")?.secret).toBe(false);
    });

    it("forces the consent screen so a re-authorization still yields a refresh token", () => {
      expect(oauth?.extraAuthorizationParams).toEqual({ prompt: "consent" });
    });

    it("spells no environment variable: the panel resolves field names, not the environment", () => {
      expect(JSON.stringify(oauth)).not.toMatch(/CONDUIT_GCAL/);
    });
  });
});
