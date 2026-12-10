import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD, envelope, fakeApi, fakeToken, testContext } from "../__fixtures__/api.js";
import adapter from "../index.js";
import type { LupaSession } from "../session.js";
import { listCouponsInput, listCouponsTool, toCoupons } from "./list-coupons.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const voucher = (id: number, overrides: Record<string, unknown> = {}) => ({
  Line1: "1€ de descuento.",
  Line2: "En ARROZ EJEMPLO 1 KG",
  Line3: "Válido hasta: 16/12/2026",
  Line4: "",
  IdVoucher: id,
  HeaderMsg: "Cupón",
  IdType: 1,
  IdSubType: 2,
  Value: "1,00",
  ValueType: "A",
  ExpDate: "2026-12-16",
  IdStateFk: 0,
  ImageUrl: "https://example.test/c/1.png",
  ...overrides,
});

const found = (list: unknown) => ({
  General: { Answer: "FOUND" },
  VouchersNewInfoList: { $: { IdCard: CARD, NRecs: "1" }, VouchersNewInfo: list },
});

const run = (session: LupaSession, input: unknown) => listCouponsTool.execute(session, input as never, {} as never) as Promise<{ total: number; coupons: ReturnType<typeof toCoupons> }>;

describe("toCoupons", () => {
  it("reads a coupon: its lines, the value as a number with its type as given, and the expiry day", () => {
    const [coupon] = toCoupons(found([voucher(7)]), "current");
    expect(coupon).toEqual({
      period: "current",
      couponId: 7,
      title: "1€ de descuento.",
      appliesTo: "En ARROZ EJEMPLO 1 KG",
      validity: "Válido hasta: 16/12/2026",
      extra: null,
      headerMessage: "Cupón",
      value: 1,
      valueType: "A",
      expiresOn: "2026-12-16",
      stateId: 0,
      imageUrl: "https://example.test/c/1.png",
    });
  });

  it("never returns the card code that comes back with the list", () => {
    expect(JSON.stringify(toCoupons(found([voucher(7)]), "current"))).not.toContain(CARD);
  });

  it("reads a lone voucher, which the XML-style list sends as an object and not an array", () => {
    expect(toCoupons(found(voucher(8)), "upcoming")).toMatchObject([{ couponId: 8, period: "upcoming" }]);
  });

  it.each([
    ["no data at all", undefined],
    ["null data", null],
    ["a NOT_FOUND answer with no list", { General: { Answer: "NOT_FOUND" } }],
    ["an empty list wrapper", { General: { Answer: "FOUND" }, VouchersNewInfoList: {} }],
    ["an empty list", found([])],
    ["an empty string where the list would be", found("")],
    ["a null list", found(null)],
  ])("reads %s as no coupons", (_name, data) => {
    expect(toCoupons(data, "current")).toEqual([]);
  });

  it("lists a repeated voucher once", () => {
    expect(toCoupons(found([voucher(7), voucher(7), voucher(9)]), "current")).toHaveLength(2);
  });

  it("copes with a voucher that has little beyond its id", () => {
    expect(toCoupons(found([{ IdVoucher: "A1" }]), "current")).toEqual([
      expect.objectContaining({ couponId: "A1", title: null, value: null, expiresOn: null }),
    ]);
  });

  it("reports drift for a data payload that is not an object, a voucher that is not one, or one without an id", () => {
    expect(() => toCoupons([1], "current")).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => toCoupons(found(["x"]), "current")).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => toCoupons(found([{ Line1: "x" }]), "current")).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("lupa_list_coupons", () => {
  const routes = {
    getVouchersAndCouponsV2: () => envelope(found([voucher(2, { ExpDate: "2026-12-30" }), voucher(1, { ExpDate: "2026-12-16" })])),
    getVouchersAndCouponsFuture: () => envelope(found([voucher(3, { ExpDate: "2027-01-10" })])),
  };

  it("reads the current coupons by default, with the card from the token, soonest expiry first", async () => {
    const token = fakeToken();
    const { fetchMock, seen } = fakeApi(routes);
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token }));

    const out = await run(session, listCouponsInput.parse({}));
    expect(out.coupons.map((c) => c.couponId)).toEqual([1, 2]);
    const call = seen.at(-1);
    expect(call?.path).toBe("getVouchersAndCouponsV2");
    expect(call?.query.get("cardId")).toBe(CARD);
    expect(call?.headers["token"]).toBe(token);
  });

  it("reads the upcoming ones on their own endpoint, and both together in expiry order", async () => {
    const { fetchMock, seen } = fakeApi(routes);
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));

    const upcoming = await run(session, listCouponsInput.parse({ include: "upcoming" }));
    expect(upcoming.coupons.map((c) => [c.couponId, c.period])).toEqual([[3, "upcoming"]]);
    expect(seen.at(-1)?.path).toBe("getVouchersAndCouponsFuture");

    const both = await run(session, listCouponsInput.parse({ include: "both" }));
    expect(both).toMatchObject({ total: 3 });
    expect(both.coupons.map((c) => c.couponId)).toEqual([1, 2, 3]);
  });

  it("answers an empty coupon list with an empty result, not an error", async () => {
    const { fetchMock } = fakeApi({ getVouchersAndCouponsV2: () => envelope({ General: { Answer: "NOT_FOUND" } }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    expect(await run(session, listCouponsInput.parse({}))).toEqual({ total: 0, coupons: [] });
  });

  it("refuses with a way forward when no token is stored", async () => {
    const { fetchMock } = fakeApi(routes);
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext());
    await expect(run(session, listCouponsInput.parse({}))).rejects.toMatchObject({ code: "auth_required" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is read-only, offers no activation, and rejects an unknown `include`", () => {
    expect(listCouponsTool.readOnly).toBe(true);
    expect(listCouponsTool.thirdPartyData).toBeUndefined();
    expect(listCouponsTool.descriptions?.["es"]).toBeTruthy();
    expect(() => listCouponsInput.parse({ include: "all" })).toThrow();
  });
});
