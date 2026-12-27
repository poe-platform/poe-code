import assert from "node:assert/strict";
import test from "node:test";
import { cookieJar, learnCookies, type Cookie } from "./cookies.js";

// curl --cookie enables the cookie engine; RFC 6265 attributes determine
// replacement, expiration and which subsequent requests receive cookies.
test("response cookies replace by domain/path/name and Max-Age overrides Expires", () => {
 const cookies: Cookie[] = [];
 const url = new URL("https://example.test/account/login");
 learnCookies(cookies, [["Set-Cookie", "session=first; HttpOnly"], ["Set-Cookie", "session=root; Path=/"]], url, 1024);
 assert.deepEqual(cookies.map(cookie => cookie.path), ["/account", "/"]);
 assert.ok(cookieJar(cookies).includes("#HttpOnly_example.test"));
 learnCookies(cookies, [["set-cookie", "session=second; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]], url, 1024);
 assert.equal(cookies.length, 2);
 assert.equal(cookies[1]!.value, "second");
 learnCookies(cookies, [["Set-Cookie", "session=deleted; Max-Age=0; Expires=Wed, 01 Jan 2098 00:00:00 GMT"]], url, 1024);
 assert.deepEqual(cookies.map(cookie => cookie.value), ["root"]);
 learnCookies(cookies, [["Set-Cookie", "session=deleted; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]], url, 1024);
 assert.deepEqual(cookies, []);
});

test("response cookies reject unrelated domains and insecure secure-cookie replacement", () => {
 const cookies: Cookie[] = [];
 const url = new URL("https://sub.example.test/");
 learnCookies(cookies, [["Set-Cookie", "bad=x; Domain=other.test"], ["Set-Cookie", "bad=x; Domain=test"],
  ["Set-Cookie", "session=secret; Secure"], ["Set-Cookie", "shared=yes; Domain=.example.test"],
  ["Set-Cookie", "__Host-bad=x; Secure; Domain=example.test"], ["Set-Cookie", "__Secure-bad=x"]], url, 1024);
 assert.deepEqual(cookies.map(cookie => cookie.name), ["session", "shared"]);
 learnCookies(cookies, [["Set-Cookie", "session=overwrite"], ["Set-Cookie", "new=x; Secure"]], new URL("http://sub.example.test/"), 1024);
 assert.equal(cookies[0]!.value, "secret");
 assert.equal(cookies.length, 2);
});

test("accumulated cookie state respects the host buffer limit", () => {
 const cookies: Cookie[] = [];
 const url = new URL("https://example.test/");
 learnCookies(cookies, [["Set-Cookie", "first=1"]], url, 100);
 assert.throws(() => learnCookies(cookies, [["Set-Cookie", "second=2"]], url, 100), /Cookie state exceeds host buffer limit/);
 assert.equal(cookies.length, 1);
});

for (const path of ["", "relative"]) test(`host-prefix cookies reject explicit Path=${path} before storage`, () => {
 const cookies: Cookie[] = [];
 const url = new URL("https://example.test/set");
 learnCookies(cookies, [["Set-Cookie", `__Host-session=secret; Secure; Path=${path}`]], url, 0);
 assert.equal(cookies.length, 0);
 learnCookies(cookies, [["Set-Cookie", "__Host-session=original; Secure; Path=/"]], url, 1024);
 learnCookies(cookies, [["Set-Cookie", `__Host-session=deleted; Secure; Path=${path}; Max-Age=0`]], url, 1024);
 assert.equal(cookies[0]!.value, "original");
});

test("wget cookie jars omit session cookies unless explicitly retained", () => {
 const cookies: Cookie[] = [{ domain: "example.test", name: "session", value: "s" },
  { domain: "example.test", name: "persistent", value: "p", expires: 4102444800 }];
 assert.equal(cookieJar(cookies, false), "# Netscape HTTP Cookie File\nexample.test\tFALSE\t/\tFALSE\t4102444800\tpersistent\tp\n");
 assert.equal(cookieJar(cookies, true), cookieJar(cookies));
 assert.ok(cookieJar(cookies).includes("\t0\tsession\ts\n"));
});
