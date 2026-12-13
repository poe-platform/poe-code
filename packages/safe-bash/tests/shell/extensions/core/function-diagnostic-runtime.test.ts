import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import type { ShellExtension } from "../../../../src/shell/extensions.js";
import { Shell } from "../../../../src/shell/shell.js";
import { ShellLimitError } from "../../../../src/shell/types.js";

const referenceBytes = readFileSync(new URL("./function-diagnostic-runtime-reference.json", import.meta.url));
const reference = JSON.parse(referenceBytes.toString()) as {
  records: { name: string; source: string; file?: string; status: number; stdoutBase64: string; stderrBase64: string }[];
};

const definition = "origin_fn() {\n:\norigin_missing;\n}\n";
const callback: ShellExtension = { name: "origin-callback", create: () => ({ builtins: [{
  name: "origin_eval", execute: context => context.evaluate(context.argumentValues[0]!),
}] }) };

async function setup(file?: string, extensions: readonly ShellExtension[] = [callback]) {
  const fs = createMemoryFuseFileSystem();
  if (file !== undefined) {
    await mkdirFusePath(fs, "/dev/fd", { recursive: true });
    await writeFuseFile(fs, "/dev/fd/3", Buffer.from(file));
  }
  const shell = new Shell({ fs: fs, extensions, env: { LC_ALL: "C" } });
  for (const command of basicCommands()) shell.register(command);
  return shell;
}

const sourced = (file: string): string => `. /dev/fd/3 3<<'ORIGIN_FILE'\n${file}ORIGIN_FILE\n`;

for (const fixture of reference.records) test(`function origin primary 5.3: ${fixture.name}`, async context => {
  const shell = await setup(fixture.file); context.after(() => shell.dispose());
  const result = await shell.exec(fixture.source);
  assert.equal(result.exitCode, fixture.status, fixture.source);
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(fixture.stdoutBase64, "base64"), fixture.source);
  assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.from(fixture.stderrBase64, "base64"), fixture.source);
});

for (const extensions of [[], [callback]]) test(`command-text function identity without oracle, extensions ${extensions.length}`, async context => {
  const shell = await setup(undefined, extensions); context.after(() => shell.dispose());
  const result = await shell.exec(`${definition}origin_fn`);
  assert.equal(result.exitCode, 127);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "shell: line 3: origin_missing: command not found\n");
});

test("sourced callback restores declaration line base without oracle", async context => {
  const shell = await setup(definition); context.after(() => shell.dispose());
  const result = await shell.exec(`${sourced(definition)}:\n:\norigin_eval origin_fn`);
  assert.equal(result.exitCode, 127);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "/dev/fd/3: line 3: origin_missing: command not found\n");
});

for (const reason of [false, 0, "", null]) test(`function diagnostics preserve root cancellation ${String(reason)} and drain cleanup`, async context => {
  const controller = new AbortController();
  let cleanups = 0;
  const lifecycle: ShellExtension = { name: "lifecycle", create: () => ({ builtins: [], start(invocation) {
    invocation.registerCleanup(async () => { await Promise.resolve(); cleanups++; });
  } }) };
  const shell = await setup(undefined, [callback, lifecycle]); context.after(() => shell.dispose());
  await assert.rejects(shell.exec(`${definition}origin_eval origin_fn`, { signal: controller.signal, stderr: { async write() { controller.abort(reason); } } }), error => Object.is(error, reason));
  assert.equal(cleanups, 1);
});

test("function diagnostic bytes use the existing shared output budget", async context => {
  const shell = await setup(); context.after(() => shell.dispose());
  await assert.rejects(shell.exec(`${definition}origin_fn`, { limits: { maxOutputBytes: 2 } }), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
});
