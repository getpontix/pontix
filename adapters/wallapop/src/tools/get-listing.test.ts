import { describe, expect, it, vi } from "vitest";
import { getListing, getListingInput, toListingDetail } from "./get-listing.js";
import item from "../__fixtures__/item.capture.json" with { type: "json" };
import type { WallapopSession } from "../session.js";

function sessionAnswering(payload: unknown) {
  const requestJson = vi.fn(async () => payload);
  return { session: { publicHttp: { requestJson } } as unknown as WallapopSession, requestJson };
}

describe("toListingDetail", () => {
  it("maps the detail into our own shape", () => {
    expect(toListingDetail(item)).toEqual({
      id: "iii999jjj000",
      title: "Consola de sobremesa slim con SSD 1TB",
      description: "Consola con firmware actualizado y varios juegos digitales.\n\nSe acepta cambio o rebaja.",
      price: 600,
      currency: "EUR",
      city: "Cerdanyola del Vallès",
      region: null,
      postalCode: "08990",
      latitude: item.location.latitude,
      longitude: item.location.longitude,
      locationApproximated: true,
      shippingAllowed: true,
      sellerId: "uuu999vvv000",
      characteristics: "Como nuevo · Sony · PlayStation 5 Slim · Negro",
      url: "https://es.wallapop.com/item/consola-ejemplo-slim-1000000005",
      modifiedAt: "2026-10-11T22:48:38.000Z",
    });
  });

  it("hands over the seller's id and nothing else about them", () => {
    const keys = Object.keys(toListingDetail(item));
    expect(keys).toContain("sellerId");
    expect(keys).not.toContain("user");
    expect(JSON.stringify(toListingDetail(item))).not.toContain("is_top_profile");
  });

  it("reads modified_date as seconds, unlike a search row's milliseconds", () => {
    expect(toListingDetail({ ...item, modified_date: 0 }).modifiedAt).toBe("1970-01-01T00:00:00.000Z");
  });

  it("reports an exact location as not approximated, and an absent flag as unknown", () => {
    expect(toListingDetail({ ...item, location: { ...item.location, approximated: false } }).locationApproximated).toBe(false);
    const { approximated: _drop, ...exact } = item.location;
    expect(toListingDetail({ ...item, location: exact }).locationApproximated).toBeNull();
  });

  it("says shipping is not allowed when the seller opted out", () => {
    const optedOut = { ...item, shipping: { item_is_shippable: true, user_allows_shipping: false } };
    expect(toListingDetail(optedOut).shippingAllowed).toBe(false);
  });

  it("needs the slug, which builds the address", () => {
    const { slug: _drop, ...noSlug } = item;
    expect(() => toListingDetail(noSlug)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("raises upstream-changed when the title moved", () => {
    expect(() => toListingDetail({ ...item, title: "plain string" })).toThrowError(
      expect.objectContaining({ code: "upstream_changed" }),
    );
  });

  it("reports absent optional fields as null", () => {
    expect(toListingDetail({ id: "abc123", title: { original: "t" }, slug: "t-1" })).toMatchObject({
      description: null,
      price: null,
      sellerId: null,
      modifiedAt: null,
      locationApproximated: null,
      shippingAllowed: null,
    });
  });
});

describe("the tool", () => {
  it("reads the item by id from the public endpoint", async () => {
    const { session, requestJson } = sessionAnswering(item);
    await getListing.execute(session, { listingId: "iii999jjj000" }, {} as never);
    expect(requestJson).toHaveBeenCalledWith("/api/v3/items/iii999jjj000");
  });

  it.each(["", "ab", "../users/me", "a/b", "abc def", "x".repeat(40)])(
    "refuses the id %j before any request",
    async (listingId) => {
      expect(getListingInput.safeParse({ listingId }).success).toBe(false);
      const { session, requestJson } = sessionAnswering(item);
      await expect(getListing.execute(session, { listingId }, {} as never)).rejects.toMatchObject({
        code: "invalid_input",
      });
      expect(requestJson).not.toHaveBeenCalled();
    },
  );

  it("is read-only and declares that it returns other people's data", () => {
    expect(getListing.readOnly).toBe(true);
    expect(getListing.thirdPartyData?.length).toBeGreaterThan(0);
  });
});
