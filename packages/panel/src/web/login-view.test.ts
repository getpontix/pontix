import { afterEach, describe, expect, it, vi } from "vitest";
import { closeLoginView, isLoginView, isLoginViewOpen, openLoginView, setLoginViewUrl } from "./login-view.js";

/** A tab as `window.open` returns it, recording what was done to it. */
function fakeTab() {
  return { closed: false, opener: {} as unknown, close: vi.fn(function (this: { closed: boolean }) { this.closed = true; }), focus: vi.fn() };
}

afterEach(() => {
  closeLoginView();
  setLoginViewUrl(null);
  vi.unstubAllGlobals();
});

describe("the sign-in browser tab", () => {
  it("recognises the viewer by origin, whatever the path", () => {
    setLoginViewUrl("http://localhost:3000/");
    expect(isLoginView("http://localhost:3000")).toBe(true);
    expect(isLoginView("http://localhost:3000/vnc.html")).toBe(true);
    expect(isLoginView("http://localhost:3001/")).toBe(false);
    expect(isLoginView("https://tienda.mercadona.es/")).toBe(false);
  });

  it("recognises nothing when sign-ins run on this machine", () => {
    expect(isLoginView("http://localhost:3000/")).toBe(false);
  });

  it("reuses the open tab and closes it when the sign-in ends", () => {
    const tab = fakeTab();
    const open = vi.fn(() => tab);
    vi.stubGlobal("window", { open, screen: { availWidth: 1440, availHeight: 800 } });

    openLoginView("http://localhost:3000/");
    // Kept on purpose: a cut opener makes the cross-origin tab unclosable.
    expect(tab.opener).not.toBeNull();
    openLoginView("http://localhost:3000/");
    expect(open).toHaveBeenCalledOnce();
    // Sized for the form, capped by the screen.
    expect(open).toHaveBeenCalledWith("http://localhost:3000/", "_blank", "popup,width=1280,height=800");
    expect(tab.focus).toHaveBeenCalledOnce();

    closeLoginView();
    expect(tab.close).toHaveBeenCalledOnce();
  });

  it("opens the viewer with its login but recognises and draws it by the plain address", () => {
    const tab = fakeTab();
    const open = vi.fn(() => tab);
    vi.stubGlobal("window", { open, screen: { availWidth: 1440, availHeight: 800 } });
    setLoginViewUrl("http://localhost:3000/", "http://pontix:p%40ss@localhost:3000/");

    // Userinfo does not change the origin.
    expect(isLoginView("http://pontix:p%40ss@localhost:3000/")).toBe(true);
    // A link's own address stays plain; only the window it opens carries the login.
    openLoginView("http://localhost:3000/vnc.html");
    expect(open).toHaveBeenCalledWith("http://pontix:p%40ss@localhost:3000/vnc.html", "_blank", expect.any(String));
  });

  it("never adds the login to an address that is not the viewer's", () => {
    const open = vi.fn(() => fakeTab());
    vi.stubGlobal("window", { open, screen: { availWidth: 1440, availHeight: 800 } });
    setLoginViewUrl("http://localhost:3000/", "http://pontix:pw@localhost:3000/");

    openLoginView("https://tienda.mercadona.es/");
    expect(open).toHaveBeenCalledWith("https://tienda.mercadona.es/", "_blank", expect.any(String));
  });

  it("ignores a credentialed address that is for another origin", () => {
    const open = vi.fn(() => fakeTab());
    vi.stubGlobal("window", { open, screen: { availWidth: 1440, availHeight: 800 } });
    setLoginViewUrl("http://localhost:3000/", "http://pontix:pw@evil.example/");

    openLoginView("http://localhost:3000/");
    expect(open).toHaveBeenCalledWith("http://localhost:3000/", "_blank", expect.any(String));
  });

  it("does nothing on close when the browser blocked the tab", () => {
    vi.stubGlobal("window", { open: vi.fn(() => null), screen: { availWidth: 1440, availHeight: 800 } });
    openLoginView("http://localhost:3000/");
    expect(() => closeLoginView()).not.toThrow();
  });

  it("reports the viewer open only while its window is", () => {
    const tab = fakeTab();
    vi.stubGlobal("window", { open: vi.fn(() => tab), screen: { availWidth: 1440, availHeight: 800 } });
    expect(isLoginViewOpen()).toBe(false);
    openLoginView("http://localhost:3000/");
    expect(isLoginViewOpen()).toBe(true);
    // The operator closed it before the sign-in ended.
    (tab as { closed: boolean }).closed = true;
    expect(isLoginViewOpen()).toBe(false);
  });

  it("reports no viewer when the browser blocked it", () => {
    vi.stubGlobal("window", { open: vi.fn(() => null), screen: { availWidth: 1440, availHeight: 800 } });
    openLoginView("http://localhost:3000/");
    expect(isLoginViewOpen()).toBe(false);
  });
});
