import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const prefix of ["", "shopt -s varredir_close; "]) {
  test(`temporary named output moves restore the source: ${prefix || "default"}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const actual = await shell.exec(`${prefix}exec 4>out; : {fd}>&4-; say record >&4; say "$? [$(<out)]"`);
    assert.equal(actual.stdout, "0 [record]\n");
    assert.equal(actual.stderr, "");
    assert.equal(actual.exitCode, 0);
  });

  test(`temporary named input moves restore the source: ${prefix || "default"}`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/input", new TextEncoder().encode("record\n"));
    const actual = await shell.exec(`${prefix}exec 4<input; : {fd}<&4-; read -r -u4 value; say "$? [$value]"`);
    assert.equal(actual.stdout, "0 [record]\n");
    assert.equal(actual.stderr, "");
    assert.equal(actual.exitCode, 0);
  });
}

for (const operator of [">&", "<&"]) {
  test(`exec named moves keep the source closed: ${operator}`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/input", new TextEncoder().encode("record\n"));
    const output = operator === ">&";
    const actual = await shell.exec(output
      ? 'exec 4>out; exec {fd}>&4-; say moved >&"$fd"; say lost >&4; say "$? [$(<out)]"'
      : 'exec 4<input; exec {fd}<&4-; read -r -u"$fd" value; : <&4; say "$? [$value]"');
    assert.equal(actual.stdout, output ? "1 [moved]\n" : "1 [record]\n");
    assert.match(actual.stderr, /4: Bad file descriptor/u);
    assert.equal(actual.exitCode, 0);
  });
}

for (const source of [
  'check() { : >&4; }; check {fd}>&4-',
  ': {fd}>&4- >&99',
]) {
  test(`temporary named moves restore the source after failure: ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const actual = await shell.exec(`exec 4>out; ${source}; say "$?"; say kept >&"$fd"; say record >&4; say "$? [$(<out)]"`);
    assert.equal(actual.stdout, "1\n0 [kept\nrecord]\n");
    assert.match(actual.stderr, /Bad file descriptor/u);
    assert.equal(actual.exitCode, 0);
  });
}

test("temporary named pipe moves retain source ownership", { timeout: 3000 }, async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const actual = await shell.exec(`
coproc pass
pid=$COPROC_PID
exec 3<&\${COPROC[0]} 4>&\${COPROC[1]}
shopt -s varredir_close
: {writer}>&4-
: {reader}<&3-
say record >&4
read -r -u3 value
say "$? [$value]"
exec 3<&- 4>&-
kill "$pid"
wait "$pid"
:
`);
  assert.equal(actual.stdout, "0 [record]\n");
  assert.equal(actual.stderr, "");
  assert.equal(actual.exitCode, 0);
});
