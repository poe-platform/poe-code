import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const redirect of ["<notpresent_here", "2>&9"]) {
  test(`varredir_close retires a named output after exec setup fails: ${redirect}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const release = t.mock.method(fs, "release", fs.release.bind(fs));

    const result = await shell.exec(`shopt -s varredir_close; exec {fd}>first ${redirect} || say fallback; say later >&"$fd"; say "$?"`);

    assert.equal(result.stdout, "fallback\n1\n");
    assert.equal(result.exitCode, 0);
    assert.ok(result.stderr.includes("10: Bad file descriptor"), result.stderr);
    assert.equal(release.mock.callCount(), 1);
    await shell.dispose();
    assert.equal(release.mock.callCount(), 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/first")), "");
  });
}

test("varredir_close retains a named output after successful exec setup", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const release = t.mock.method(fs, "release", fs.release.bind(fs));

  const result = await shell.exec('shopt -s varredir_close; exec {fd}>first; say later >&"$fd"; say "$?"; exec {fd}>&-');

  assert.equal(result.stdout, "0\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(release.mock.callCount(), 1);
  await shell.dispose();
  assert.equal(release.mock.callCount(), 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/first")), "later\n");
});
