import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("native crypt password hashes match recorded OpenSSL formats", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    // Recorded with OpenSSL 3.0.13 and the explicit salt "saltsalt".
    for (const [mode, password, expected] of [
      ["1", "password", "$1$saltsalt$qjXMvbEw8oaL.CzflDtaK/\n"],
      ["1", "Zażółć", "$1$saltsalt$b2J2meiNtLx7ONc0fRFZX.\n"],
      ["apr1", "password", "$apr1$saltsalt$yAAkm4libquA.ZWLHbSBq/\n"],
      ["apr1", "Zażółć", "$apr1$saltsalt$hYQpSwbFGTK/UElmhsf1.0\n"],
      ["5", "password", "$5$saltsalt$gOjOtoMpVhru2uyjeJSEc/JaLQWOXMNmlOnj6T4AtC.\n"],
      ["5", "Zażółć", "$5$saltsalt$w2RpTn2rRHadNpmFfsUEtSgpsjicjmItLR6LoQp/nnC\n"],
      ["6", "password", "$6$saltsalt$qFmFH.bQmmtXzyBY0s9v7Oicd2z4XSIecDzlB5KiA2/jctKu9YterLp8wwnSq.qc.eoxqOmSuNp2xS0ktL3nh/\n"],
      ["6", "Zażółć", "$6$saltsalt$Jdf40e9od91b/52PzjAjHq2DI13y6scb.F1dPQqDOIJ/1uQbEjJPDbLJ76eTMHhil5AdYHJiRw8hPkWpwzU9v0\n"],
    ]) {
      const result = await shell.exec(`openssl passwd -${mode} -salt saltsalt '${password}'`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected, `${mode}: ${password}`);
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
