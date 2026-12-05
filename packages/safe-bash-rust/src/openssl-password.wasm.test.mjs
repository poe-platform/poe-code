import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("native crypt password hashes match independent OpenSSL formats", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    for (const mode of ["1", "apr1", "5", "6"]) {
      for (const password of ["password", "Zażółć"]) {
        const args = ["passwd", `-${mode}`, "-salt", "saltsalt", password];
        const expected = execFileSync("openssl", args, {encoding: "utf8"});
        const result = await shell.exec(`openssl passwd -${mode} -salt saltsalt '${password}'`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected, `${mode}: ${password}`);
      }
    }
  } finally { await shell.dispose(); }
});

test("native crypt passwords enforce the portable command's byte limit", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    const accepted = await shell.exec(`openssl passwd -5 -salt salt '${"a".repeat(1024)}'`);
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.match(accepted.stdout, /^\$5\$salt\$/);
    const result = await shell.exec(`openssl passwd -5 -salt salt '${"a".repeat(1025)}'`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /maximum password size/);
  } finally { await shell.dispose(); }
});

test("native crypt passwords reject excessive rounds before hashing", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    const result = await shell.exec("openssl passwd -5 -salt 'rounds=1000001$salt' password");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /maximum iterations/);
  } finally { await shell.dispose(); }
});
