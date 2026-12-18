import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const [name, escape, character] of [
  ["carriage return", "\\r", "\r"],
  ["vertical tab", "\\v", "\v"],
  ["form feed", "\\f", "\f"],
] as const) {
  test(`arithmetic rejects a ${name} in a variable operand`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`v=$'10${escape}'; say "$((v+2))"; say published`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("arithmetic syntax error"), result.stderr);
  });

  test(`mapfile preserves ${name} records and rejects their integer conversion`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/mdata", new TextEncoder().encode(`10${character}\n20${character}\n`));

    const records = await shell.exec('mapfile -t amounts </mdata; args "${amounts[@]}"');
    assert.equal(records.exitCode, 0);
    assert.equal(records.stderr, "");
    assert.deepEqual(JSON.parse(records.stdout), [`10${character}`, `20${character}`]);

    const result = await shell.exec('declare -ai amounts; mapfile -t amounts </mdata\nsay "published ${amounts[*]}"');
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("arithmetic syntax error"), result.stderr);
  });
}

for (const [name, escape] of [
  ["space", " "],
  ["horizontal tab", "\\t"],
  ["newline", "\\n"],
] as const) {
  test(`arithmetic accepts ${name} around operands and prefix increments`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`v=$'${escape}10${escape}'; x=2; increment=$'++${escape}x'; say "$((v+2)):$((increment)):$x"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "12:3:3\n");
    assert.equal(result.stderr, "");
  });
}

test("integer mapfile accepts horizontal tabs and retained newline delimiters", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('declare -ai amounts; mapfile amounts; say "published ${amounts[*]}"', {
    stdin: "10\t\n20\t\n",
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "published 10 20\n");
  assert.equal(result.stderr, "");
});
