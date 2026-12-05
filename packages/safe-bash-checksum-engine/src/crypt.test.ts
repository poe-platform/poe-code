import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import test from "node:test";
import {cryptPassword} from "./crypt.js";

test("Rust crypt hashes match OpenSSL and keep concurrent calls separate", async () => {
  const cases = ["1", "apr1", "5", "6"].flatMap(mode => ["password", "Zażółć"].map(password => ({mode, password})));
  await Promise.all(cases.map(async ({mode, password}) => {
    const rounds = mode === "1" || mode === "apr1" ? 1000 : 5000;
    const actual = await cryptPassword(mode, new TextEncoder().encode(password), new TextEncoder().encode("salt"), rounds, new AbortController().signal);
    const expected = execFileSync("openssl", ["passwd", `-${mode}`, "-salt", "salt", password], {encoding: "utf8"}).trim();
    assert.equal(`$${mode}$salt$${actual}`, expected);
  }));
});

test("Rust crypt rounds yield and preserve cancellation reasons", async () => {
  const controller = new AbortController();
  const reason = new Error("stop password derivation");
  const password = new TextEncoder().encode("password");
  const salt = new TextEncoder().encode("salt");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(cryptPassword("6", password, salt, 1_000_000, controller.signal), error => error === reason);
    assert.equal(await cryptPassword("1", password, salt, 1000, new AbortController().signal), "qJH7.N4xYta3aEG/dfqo/0");
    assert.equal(new TextDecoder().decode(password), "password");
    assert.equal(new TextDecoder().decode(salt), "salt");
  } finally { clearTimeout(timer); }
});

test("Rust crypt preserves long passwords and custom SHA rounds", async () => {
  for (const mode of ["1", "5", "6"]) {
    for (const length of [65, 129, 255]) {
      const password = "p".repeat(length);
      const rounds = mode === "1" ? 1000 : 1001;
      const salt = mode === "1" ? "salt" : "rounds=1001$salt";
      const expected = execFileSync("openssl", ["passwd", `-${mode}`, "-salt", salt, password], {encoding: "utf8"}).trim().split("$").at(-1);
      assert.equal(await cryptPassword(mode, new TextEncoder().encode(password), new TextEncoder().encode("salt"), rounds, new AbortController().signal), expected, `${mode}/${length}`);
    }
  }
});

test("Rust crypt rejects rounds that would truncate at the Wasm boundary", async () => {
  for (const rounds of [0, -1, 1.5, NaN, Infinity, 2 ** 32]) {
    await assert.rejects(cryptPassword("5", new Uint8Array(), new Uint8Array(), rounds, new AbortController().signal), /invalid crypt rounds/);
  }
});
