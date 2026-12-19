import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const length of [4096, 4097, 16_384]) {
  test(`source reuses unchanged ${length}-character units and reads changed content`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    const source = (`if ((0)); then : ${"abc ".repeat(980)}; fi; ((k+=1))`).padEnd(length);
    const changed = source.replace("k+=1", "k+=2");
    let probes = 0;
    const charCodeAt = String.prototype.charCodeAt;
    context.mock.method(String.prototype, "charCodeAt", function (this: string, position: number) {
      if (this.length === length && (String(this) === source || String(this) === changed)) probes++;
      return charCodeAt.call(this, position);
    });
    await writeFuseFile(fs, "/cached", new TextEncoder().encode(source));
    const cold = await shell.exec('k=0; source /cached; say "$k"');
    assert.equal(cold.exitCode, 0, cold.stderr);
    assert.equal(cold.stdout, "1\n");
    assert.ok(probes > 0, "the initial load should parse the source");
    probes = 0;
    const command = 'shopt -s expand_aliases; k=0; for ((i=0;i<3;i++)); do source /cached; done; say "$k"';
    for (let run = 0; run < 2; run++) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "3\n");
      assert.equal(probes, 0, "unchanged source should reuse its parsed unit");
    }
    await writeFuseFile(fs, "/cached", new TextEncoder().encode(changed));
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "6\n");
    assert.ok(probes > 0, "changed source should be parsed");
    probes = 0;
    assert.equal((await shell.exec(command)).stdout, "6\n");
    assert.equal(probes, 0, "changed source should also reuse its parsed unit");
  });
}


test("large sourced heredocs repeat their warnings on every load", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const body = "x".repeat(4097) + "\n";
  await writeFuseFile(fs, "/warning", new TextEncoder().encode("pass <<EOF\n" + body));
  for (let run = 0; run < 2; run++) {
    const result = await shell.exec("source /warning");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, body);
    assert.equal(result.stderr.split(": warning:").length - 1, 1, result.stderr);
    assert.ok(result.stderr.includes("here-document"), result.stderr);
  }
});

test("large sourced scripts apply syntax changes before parsing the next unit", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/multiline", new TextEncoder().encode("shopt -s extglob\nargs @(a|b)".padEnd(4097)));
  for (let run = 0; run < 2; run++) {
    const result = await shell.exec("shopt -u extglob; source /multiline");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["@(a|b)"]');
  }
});


test("sourced units follow alias additions, changes and removal within one invocation", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const source = "say original";
  await writeFuseFile(fs, "/aliases", new TextEncoder().encode(source));
  let probes = 0;
  const charCodeAt = String.prototype.charCodeAt;
  context.mock.method(String.prototype, "charCodeAt", function (this: string, position: number) {
    if (String(this) === source) probes++;
    return charCodeAt.call(this, position);
  });
  const result = await shell.exec(`shopt -s expand_aliases
source /aliases
alias say='say first'
source /aliases
alias say='say second'
source /aliases
unalias say
source /aliases`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["original\nfirst original\nsecond original\noriginal\n", "", 0]);
  assert.ok(probes > 0);
  probes = 0;
  const warm = await shell.exec("shopt -s expand_aliases; alias unused=say; unalias -a; source /aliases; source /aliases");
  assert.deepEqual([warm.stdout, warm.stderr, warm.exitCode], ["original\noriginal\n", "", 0]);
  assert.equal(probes, 0, "an emptied alias table should reuse the unexpanded unit");
});

test("sourced units apply newly defined aliases before parsing the next line", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/define-alias", new TextEncoder().encode("alias say='say expanded'\nsay original"));
  for (let run = 0; run < 2; run++) {
    const result = await shell.exec("shopt -s expand_aliases; source /define-alias");
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["expanded original\n", "", 0]);
  }
});
