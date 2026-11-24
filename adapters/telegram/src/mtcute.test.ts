import { describe, expect, it } from "vitest";
import * as mt from "@mtcute/node";
import { TelegramRpcError } from "./port.js";
import { wrap } from "./mtcute.js";

// The library's real error class, not a stand-in: this is where its text
// normalization meets our mapping.
describe("wrap", () => {
  it("keeps the flood wait seconds the library carries apart from the text", () => {
    const error = mt.tl.RpcError.fromTl({ _: "rpc_error", errorCode: 420, errorMessage: "FLOOD_WAIT_42" });
    const wrapped = wrap(mt, error);
    expect(wrapped).toBeInstanceOf(TelegramRpcError);
    expect((wrapped as TelegramRpcError).seconds).toBe(42);
  });

  it("keeps a plain error's text", () => {
    const error = mt.tl.RpcError.fromTl({ _: "rpc_error", errorCode: 401, errorMessage: "AUTH_KEY_UNREGISTERED" });
    const wrapped = wrap(mt, error) as TelegramRpcError;
    expect(wrapped.text).toBe("AUTH_KEY_UNREGISTERED");
    expect(wrapped.seconds).toBeUndefined();
  });

  it("never turns a migration's DC number into a wait", () => {
    const error = mt.tl.RpcError.fromTl({ _: "rpc_error", errorCode: 303, errorMessage: "PHONE_MIGRATE_4" });
    expect((wrap(mt, error) as TelegramRpcError).seconds).toBeUndefined();
  });

  it("passes anything else through", () => {
    const error = new Error("boom");
    expect(wrap(mt, error)).toBe(error);
  });
});
