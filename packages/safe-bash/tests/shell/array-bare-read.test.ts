import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const reads of [2, 12]) {
  test(`bare array reads reuse UTF-8 strings across ${reads} expansions`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const payload = "é💡".repeat(1024);
    const decode = context.mock.method(TextDecoder.prototype, "decode");
    const result = await shell.exec(`a=("$payload"); for ((i=0;i<${reads};i++)); do : "\${a}" || break; done; args "$i" "$a" "\${a[0]}"`, {
      state: { cwd: "/", variables: { payload } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [String(reads), payload, payload]);
    assert.equal(decode.mock.calls.filter(call => call.arguments[0]?.byteLength === 6144).length, 0);
  });
}

for (const [name, source, expected] of [
  ["empty slot zero", 'set -u; a=("" tail); args "$a" "${a}" "${a[0]}"', ["", "", ""]],
  ["absent slot zero", 'a=([2]=tail); args "$a" "${a}" "${a[0]}"', ["", "", ""]],
  ["replacement and append", 'a=(é tail); old=$a; a[0]=💡; a+=新; args "$old" "$a" "${a[0]}" "${a[1]}"', ["é", "💡新", "💡新", "tail"]],
  ["deletion after retention", 'a=(é tail); old=$a; unset "a[0]"; args "$old" "$a" "${a[1]}"', ["é", "", "tail"]],
  ["unquoted splitting", 'a=("é 💡"); args $a', ["é", "💡"]],
] as const) {
  test(`bare array reads preserve ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  });
}

for (const source of ['a=()', 'a=([2]=tail)', 'a=(old); unset "a[0]"']) {
  test(`bare array reads reject missing slot zero under nounset: ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`set -u; ${source}; args "$a"; say unreachable`);
    assert.equal(result.exitCode, 127);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /unbound variable/u);
  });
}

test("bare array reads retain invalid UTF-8 bytes after replacing the array", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('a=($\'\\xffé\'); old=$a; a[0]=new; pass <<<"$old"; pass <<<"$a"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(255, 195, 169, 10, 110, 101, 119, 10));
});

test("reused strings still count toward the expansion payload limit", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let assigned = false;
  shell.register({ name: "ready", execute() { assigned = true; return { exitCode: 0 }; } });
  for (const maxExpansionBytes of [24, 96]) {
    assigned = false;
    const result = await shell.exec('a=(é💡); ready; : "$a$a$a$a"', { limits: { maxExpansionBytes, maxExpansionFields: 100 } });
    assert.equal(assigned, true, "the stored array fits before expansion");
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, maxExpansionBytes === 24 ? 1 : 0);
    assert.equal(result.stderr, maxExpansionBytes === 24 ? "shell: line 1: indexed array: private payload limit exceeded\n" : "");
  }
});
