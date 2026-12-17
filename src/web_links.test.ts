import { expect, test } from "bun:test";
import { callbackRedirect } from "./web_links";

test.each(["https://claude.ai/oauth/authorize", "https://claude.com/cai/oauth/authorize"])(
  "%s supplies the callback port in its browser URL",
  authorization => {
    const callback = "http://localhost:63378/callback";
    expect(callbackRedirect(`${authorization}?redirect_uri=${encodeURIComponent(callback)}`)?.href).toBe(callback);
    expect(callbackRedirect(`${authorization}?opaque`)).toBeNull();
  },
);

test("any query parameter can supply a loopback callback", () => {
  for (const callback of ["http://127.0.0.1:4587/finish", "http://[::1]:4587/finish"])
    expect(callbackRedirect(`https://example.com/login?return_to=${encodeURIComponent(callback)}`)?.href).toBe(
      callback,
    );
});

test("callback parameters must identify a single loopback port", () => {
  const url = new URL("https://example.com/login");
  url.searchParams.set("return_to", "http://localhost.example.com:4587/finish");
  expect(callbackRedirect(url.href)).toBeNull();
  url.searchParams.set("return_to", "http://localhost:4587/finish");
  url.searchParams.set("another", "http://localhost:4588/finish");
  expect(callbackRedirect(url.href)).toBeNull();
});
