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

  it("has not been verified against a live account", () => {
    expect(adapter.verifiedAt).toBeUndefined();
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
});
