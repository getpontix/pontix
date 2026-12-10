import { describe, expect, it } from "vitest";
import * as mt from "./node-runtime.js";
import { TelegramRpcError } from "./port.js";
import { describeMedia, mapStreamErrors, wrap } from "./mtcute.js";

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

describe("mapStreamErrors", () => {
  it("hands on the chunks before a mid-stream flood wait, then maps it with its seconds", async () => {
    async function* source(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([1, 2]);
      throw mt.tl.RpcError.fromTl({ _: "rpc_error", errorCode: 420, errorMessage: "FLOOD_WAIT_7" });
    }
    const received: number[] = [];
    let caught: unknown;
    try {
      for await (const chunk of mapStreamErrors(mt, source())) received.push(...chunk);
    } catch (error) {
      caught = error;
    }
    expect(received).toEqual([1, 2]);
    expect(caught).toBeInstanceOf(TelegramRpcError);
    expect((caught as TelegramRpcError).seconds).toBe(7);
  });

  it("passes a clean stream through untouched", async () => {
    async function* source(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([3]);
    }
    const received: number[] = [];
    for await (const chunk of mapStreamErrors(mt, source())) received.push(...chunk);
    expect(received).toEqual([3]);
  });
});

describe("describeMedia", () => {
  it("keeps a document's own file name, type and size", () => {
    expect(describeMedia({ type: "document", fileName: "Informe.pdf", mimeType: "application/pdf", fileSize: 900 }, 5)).toEqual({
      name: "Informe.pdf",
      mimeType: "application/pdf",
      size: 900,
    });
  });

  it("names a photo from its kind and message id, always as a JPEG", () => {
    expect(describeMedia({ type: "photo", fileSize: 10 }, 42)).toEqual({ name: "photo-42.jpg", mimeType: "image/jpeg", size: 10 });
  });

  it("guesses the extension from the mime type when the sender gave no name", () => {
    expect(describeMedia({ type: "voice", fileName: null, mimeType: "audio/ogg" }, 7)).toEqual({
      name: "voice-7.ogg",
      mimeType: "audio/ogg",
    });
    expect(describeMedia({ type: "video", mimeType: "video/mp4" }, 8).name).toBe("video-8.mp4");
  });

  it("falls back to a generic type and no extension for an unknown one", () => {
    expect(describeMedia({ type: "document", fileName: "", mimeType: "" }, 9)).toEqual({
      name: "document-9",
      mimeType: "application/octet-stream",
    });
  });

  it("leaves the size out when unknown", () => {
    expect(describeMedia({ type: "document", fileName: "a.txt", mimeType: "text/plain" }, 1)).not.toHaveProperty("size");
  });

  it("refuses a message without an attachment", () => {
    expect(() => describeMedia(null, 1)).toThrowError(expect.objectContaining({ code: "invalid_input" }));
  });

  it("refuses an attachment that is not a file", () => {
    expect(() => describeMedia({ type: "poll" }, 1)).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    expect(() => describeMedia({ type: "location" }, 1)).toThrowError(/not a file/);
  });
});
