import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const redirect of ["{fd}>&-", "10>&-"]) {
  test(`function call honors ${redirect} after opening a named descriptor`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`f(){ say inside >&"$fd"; }; f {fd}>first ${redirect}; say "status=$?"; say after >&"$fd"; say "first=$(<first)"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "status=1\nfirst=after\n");
    assert.match(result.stderr, /10: Bad file descriptor/);
  });
}

test("function call honors a numeric replacement after opening a named descriptor", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('f(){ say inside >&"$fd"; }; f {fd}>first 10>second; say "status=$?"; say after >&"$fd"; say "first=$(<first)"; say "second=$(<second)"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "status=0\nfirst=after\nsecond=inside\n");
  assert.equal(result.stderr, "");
});

test("function call restores a named descriptor opened by a preceding exec", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('f(){ say inside >&"$fd"; }; exec {fd}>first; f {fd}>&-; say "status=$?"; say after >&"$fd"; say "first=$(<first)"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "status=1\nfirst=after\n");
  assert.match(result.stderr, /10: Bad file descriptor/);
});
