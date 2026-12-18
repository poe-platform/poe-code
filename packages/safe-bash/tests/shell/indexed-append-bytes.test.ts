import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { Runtime } from "../../src/shell/runtime.js";
import { stateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const count of [100, 200]) {
  test(`indexed appends scan linearly for ${count} chunks`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const charCodeAt = String.prototype.charCodeAt;
    let reads = 0;
    String.prototype.charCodeAt = function (index: number) {
      if (this.length > 1000) reads++;
      return charCodeAt.call(this, index);
    };
    try {
      const result = await shell.exec(`a=(); for ((i=0;i<${count};i++)); do a[1]+=${"x".repeat(100)}; done; say "\${#a[1]}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${count * 100}\n`);
    } finally { String.prototype.charCodeAt = charCodeAt; }
    assert.ok(reads <= count * 100 * 3, `scanned ${reads} characters for ${count * 100} appended bytes`);
  });
}

for (const maxExpansionBytes of [Infinity, 4096]) {
  test(`indexed appends retain exact byte counts with byte limit ${maxExpansionBytes}`, async context => {
    const { shell } = setup({ env: { high: "\ud83d", low: "\ude00" }, limits: { maxExpansionBytes } });
    context.after(() => shell.dispose());
    const observed: Array<{ value: string; bytes: number }> = [];
    const simple = Runtime.prototype.simple;
    context.mock.method(Runtime.prototype, "simple", async function(this: Runtime, ...args: Parameters<Runtime["simple"]>) {
      if (args[0].words[0]?.plain === "say") {
        const text = stateMonitor(args[1])!.store!.get("a")!.values.get(1)!.text!;
        assert.equal(typeof text.shellValue, "string");
        if (maxExpansionBytes !== Infinity) assert.equal(text.admission.payload, text.bytes);
        observed.push({ value: String(text.shellValue), bytes: text.bytes });
      }
      return simple.apply(this, args);
    });
    const result = await shell.exec(`a=(); a[1]+=é; say; a[1]+=😀; say; a[1]=短; a[1]+=é; say; a[1]=$high; a[1]+=$low; say; a[1]+=$low; say; a[1]=$high; a[1]+=; say; a[1]+=x; say; a=(); a[1]+=é; say`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(observed, ["é", "é😀", "短é", "😀", "😀\ude00", "\ud83d", "\ud83dx", "é"].map(value => ({ value, bytes: Buffer.byteLength(value) })));
  });
}

test("indexed appends preserve raw byte values", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) commands.register(command);
  const result = await shell.exec("a=(); a[1]=$'\\xff'; a[1]+=é; a[1]+=$'\\xfe'; printf %s \"${a[1]}\"");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdoutBytes, new Uint8Array([255, 195, 169, 254]));
});

test("indexed appends enforce the retained byte limit", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`set -e; a=(); a[1]=é; say initialized; for ((i=0;i<16;i++)); do a[1]+=${"é".repeat(50)}; done; say unreachable`, { limits: { maxExpansionBytes: 1024 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "initialized\n");
  assert.match(result.stderr, /private payload limit exceeded/);
});
