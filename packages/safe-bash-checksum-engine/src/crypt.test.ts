import assert from "node:assert/strict";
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
  await assert.rejects(formatCryptPassword("aixmd5", new Uint8Array(), new Uint8Array(), 999, context), /iterations/);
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

test("Rust crypt hashes match recorded OpenSSL outputs and keep concurrent calls separate", async () => {
  // OpenSSL 3.0.13: openssl passwd -<mode> -salt salt <password>.
  const cases = [
    {mode: "1", password: "password", expected: "$1$salt$qJH7.N4xYta3aEG/dfqo/0"},
    {mode: "1", password: "Zażółć", expected: "$1$salt$9Y/lrtaKDUa4mVPQ6lRzX0"},
    {mode: "apr1", password: "password", expected: "$apr1$salt$Xxd1irWT9ycqoYxGFn4cb."},
    {mode: "apr1", password: "Zażółć", expected: "$apr1$salt$jy4W65Pf0m46HcWzRviXc1"},
    {mode: "5", password: "password", expected: "$5$salt$Gcm6FsVtF/Qa77ZKD.iwsJlCVPY0XSMgLJL0Hnww/c1"},
    {mode: "5", password: "Zażółć", expected: "$5$salt$vD4PjovllRSaSvl0E5rIiDs1VVR1uxu6mPIWPT9BHY6"},
    {mode: "6", password: "password", expected: "$6$salt$IxDD3jeSOb5eB1CX5LBsqZFVkJdido3OUILO5Ifz5iwMuTS4XMS130MTSuDDl3aCI6WouIL9AjRbLCelDCy.g."},
    {mode: "6", password: "Zażółć", expected: "$6$salt$AdWmeIhFo1WIotYDkmpRMSs8iaCaoaB/iMd1dRk7DhWpDqsUI1pFk3CzCBkCCzL177JIUhVDM9SH7azYAHAvz/"},
  ];
  await Promise.all(cases.map(async ({mode, password, expected}) => {
    const rounds = mode === "1" || mode === "apr1" ? 1000 : 5000;
    const actual = await cryptPassword(mode, new TextEncoder().encode(password), new TextEncoder().encode("salt"), rounds, new AbortController().signal);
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
  // OpenSSL 3.0.13: openssl passwd -<mode> -salt <salt> <password>.
  // Salt is salt for MD5 and rounds=1001$salt for SHA; password is p repeated length times.
  const cases = [
    {mode: "1", length: 65, expected: "Mani.MYoVTi/v6zx5sEVN0"},
    {mode: "1", length: 129, expected: "ooO25RnWmmxwkVH7WEh2S."},
    {mode: "1", length: 255, expected: "lPLFVMmdKFg6pNXs3isTw/"},
    {mode: "5", length: 65, expected: "wt/zpGvsqloSHwdaLIcdSAyAoaw8l6ksiVJNB.XCs5."},
    {mode: "5", length: 129, expected: "e3yhHKvTtCUerifKYO2Vix6uwMlulLGRY0p85RAuPvD"},
    {mode: "5", length: 255, expected: "w.Fm7eEcN6VCiTUAGMTSdNWlTSnZVxZbUVi4HrZTFT5"},
    {mode: "6", length: 65, expected: "fSVxMmKySWbV4hWLZSbYChS.2zqsxBCaXZ.WwlgaxcUmr25ZBNyLkss/y9AZ8BTqucYb8Af94dkb7gd5xHcX.1"},
    {mode: "6", length: 129, expected: "Ee8B9DR1HO0EPxmdfm3x9zK.VhIOl4fRY0.7oNmj7Gwq./kxwfcrbh4/ZVCEs97BObC71xRtKhPqxVW9F5MOY1"},
    {mode: "6", length: 255, expected: "KKDcMV39mYHXgH4SRxQnWiAvcvBoKvwDXjABZaN2Hac1KoB9vjNG6OKRaC0tl/Fc.cHx4SiGFUFKRyvoTUYxk1"},
  ];
  for (const {mode, length, expected} of cases) {
    const password = "p".repeat(length);
    const rounds = mode === "1" ? 1000 : 1001;
    assert.equal(await cryptPassword(mode, new TextEncoder().encode(password), new TextEncoder().encode("salt"), rounds, new AbortController().signal), expected, `${mode}/${length}`);
  }
});

test("Rust crypt rejects rounds that would truncate at the Wasm boundary", async () => {
  for (const rounds of [0, -1, 1.5, NaN, Infinity, 2 ** 32]) {
    await assert.rejects(cryptPassword("5", new Uint8Array(), new Uint8Array(), rounds, new AbortController().signal), /invalid crypt rounds/);
  }
});
