import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Capture } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";

for (const size of [1024 * 1024, 16 * 1024 * 1024]) {
  for (const prefix of [[], [65]]) {
    test(`substitution retains only content before a ${size}-byte newline suffix (${prefix.length} content bytes)`, async context => {
      const { shell, fs } = setup();
      context.after(() => shell.dispose());
      const input = new Uint8Array(size).fill(10);
      input.set(prefix);
      await writeFuseFile(fs, "/input", input);
      const captured: { length: number; storage: number }[] = [];
      const takeBytes = Capture.prototype.takeBytes;
      context.mock.method(Capture.prototype, "takeBytes", function (this: Capture) {
        const buffers = new Set(this.chunks.map(chunk => chunk.buffer));
        captured.push({ length: this.length, storage: [...buffers].reduce((total, buffer) => total + buffer.byteLength, 0) });
        return takeBytes.call(this);
      });
      const result = await shell.exec('value=$(</input); args "$value"');
      assert.equal(result.stdout, prefix.length ? '["A"]' : '[""]');
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.ok(captured.some(capture => capture.length === prefix.length), JSON.stringify(captured));
      assert.ok(captured.every(capture => capture.length <= 5 && capture.storage <= 4096), JSON.stringify(captured));
    });
  }
}

test("substitution restores interior newlines across NULs and chunks and preserves binary bytes", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) commands.register(command);
  const chunks = [Uint8Array.of(0xc3), Uint8Array.of(0, 0xa9, 10), new Uint8Array(8192).fill(10),
    Uint8Array.of(0, 10, 0), Uint8Array.of(0xff, 10, 0, 66, 10), Uint8Array.of(0, 10, 0)];
  commands.register({ name: "emit", async execute({ stdout }) {
    for (const chunk of chunks) {
      const producer = chunk.slice();
      await stdout.write(producer);
      producer.fill(88);
    }
    return { exitCode: 7 };
  } });
  const expected = new Uint8Array(2 + 8194 + 4);
  expected.set([0xc3, 0xa9]);
  expected.fill(10, 2, 2 + 8194);
  expected.set([0xff, 10, 66, 10], 2 + 8194);
  const result = await shell.exec('value=$(emit); echo "$?:$value"');
  assert.deepEqual(result.stdoutBytes, Uint8Array.from([55, 58, ...expected]));
  assert.equal(result.stderr, "shell: line 1: warning: command substitution: ignored null byte in input\n");
  assert.equal(result.exitCode, 0);
  const ordinary = await shell.exec("emit");
  assert.deepEqual(ordinary.stdoutBytes, Uint8Array.from(chunks.flatMap(chunk => [...chunk])));
  assert.equal(ordinary.stderr, "");
  assert.equal(ordinary.exitCode, 7);
});

for (const input of ["\n\n\n\n\n", "\0\n\0\n\0"]) {
  test(`discarded substitution bytes still count against the output limit: ${JSON.stringify(input)}`, async context => {
    const { shell } = setup({ limits: { maxOutputBytes: 4 } });
    context.after(() => shell.dispose());
    await assert.rejects(shell.exec("value=$(pass)", { stdin: input }), /maxOutputBytes/u);
  });
}

test("restored interior newlines are charged only once", async context => {
  const { shell, commands } = setup({ limits: { maxOutputBytes: 10 } });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) commands.register(command);
  commands.register({ name: "emit", async execute({ stdout }) {
    await stdout.write(Uint8Array.of(65, 10));
    await stdout.write(Uint8Array.of(10, 66, 10));
    return { exitCode: 0 };
  } });
  const result = await shell.exec('value=$(emit); echo "$value"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "A\n\nB\n");
});
