import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import test from "node:test";
import {readFileSync} from "node:fs";
import {cryptPassword, formatCryptPassword} from "./crypt.js";

test("formatted Rust password hashes preserve native bytes across concurrent calls", async () => {
  const cases = readFileSync(new URL("../tests/fixtures/crypt-formatted.txt", import.meta.url), "utf8").trim().split("\n").filter(line => !line.startsWith("#"));
  await Promise.all(cases.map(async line => {
    const [mode, saltHex, expectedHex] = line.split(" ") as [string, string, string];
    const password = new TextEncoder().encode("password"), salt = Buffer.from(saltHex, "hex");
    const actual = await formatCryptPassword(mode, password, salt, 1000000, {signal: new AbortController().signal});
    assert.deepEqual(Buffer.from(actual), Buffer.from(expectedHex, "hex"), line);
    assert.equal(new TextDecoder().decode(password), "password");
    assert.equal(salt.toString("hex"), saltHex);
  }));
});

test("formatted Rust password hashing closes admission during cleanup and cancellation", async () => {
  for (const abort of [false, true]) {
    const controller = new AbortController(), reason = new Error("cancelled password hash");
    let close!: () => void | Promise<void>;
    const password = new TextEncoder().encode("password"), salt = new TextEncoder().encode("rounds=1000000$salt");
    const result = formatCryptPassword("6", password, salt, 1000000, {
      signal: controller.signal,
      registerCleanup(cleanup) { close = cleanup; },
    });
    if (abort) controller.abort(reason);
    await close();
    await assert.rejects(result, error => abort ? error === reason : error instanceof Error && error.message.includes("closed"));
    assert.equal(controller.signal.aborted, abort);
    assert.equal(new TextDecoder().decode(password), "password");
    assert.equal(await cryptPassword("1", password, new TextEncoder().encode("salt"), 1000, new AbortController().signal), "qJH7.N4xYta3aEG/dfqo/0");
  }
});

test("formatted Rust password hashing rejects malformed input and excessive rounds", async () => {
  const context = {signal: new AbortController().signal};
  for (const salt of ["rounds=1000001$salt", "rounds=-1$salt", "rounds=bad$salt", "rounds=1000"]) {
    await assert.rejects(formatCryptPassword("6", new Uint8Array(), new TextEncoder().encode(salt), 1000000, context), /rounds|iterations/);
  }
  for (const bytes of [null, "password", new DataView(new ArrayBuffer(1))]) {
    await assert.rejects(formatCryptPassword("1", bytes as unknown as Uint8Array, new Uint8Array(), 1000000, context), /Uint8Array/);
  }
  const detached = new Uint8Array([1]);
  structuredClone(detached, {transfer: [detached.buffer]});
  await assert.rejects(formatCryptPassword("1", detached, new Uint8Array([2]), 1000000, context));
  const output = await formatCryptPassword("1", new TextEncoder().encode("password"), new TextEncoder().encode("salt"), 1000000, context);
  assert.equal(new TextDecoder().decode(output), "$1$salt$qJH7.N4xYta3aEG/dfqo/0");
});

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
