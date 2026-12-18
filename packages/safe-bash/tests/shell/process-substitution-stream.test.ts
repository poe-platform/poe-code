import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { basicCommands } from "../../src/commands/basic.js";

for (const maxOutputBytes of [100000, 128]) {
  test(`input process substitution stops after one record with output limit ${maxOutputBytes}`, async context => {
    const fs = createMemoryFuseFileSystem();
    let paths = 0;
    const getpath = fs.getpath!.bind(fs);
    fs.getpath = (...args) => { paths++; return getpath(...args); };
    const shell = new Shell({ fs, limits: { maxOutputBytes } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec('read first < <(for i in {1..1000}; do echo "$i"; done); echo "$first"');

    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1\n", ""]);
    assert.ok(paths < 100, `producer continued after reader finished: ${paths} getpath calls`);
  });
}

for (const [script, stdout] of [
  ['while read first; do echo "$first"; done < <(for i in {1..20}; do echo "$i"; done)', Array.from({ length: 20 }, (_, i) => `${i + 1}\n`).join("")],
  ['exec 3< <(echo first; echo second); read -u 3 first; exec 4<&3; exec 3<&-; read -u 4 second; exec 4<&-; echo "$first:$second"', "first:second\n"],
  ['f(){ local value=before; exec 3< <(echo "$value"; echo "$value"); }; f; value=after; read -u 3 first; read -u 3 second; exec 3<&-; echo "$first:$second"', "before:before\n"],
  [': <(for i in {1..1000}; do echo "$i"; done); echo done', "done\n"],
] as const) {
  test(`streamed process substitution: ${script}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), limits: { pipeHighWaterMark: 1 } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());
    const result = await shell.exec(script);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  });
}

for (const maxOutputBytes of [1, 3, 4]) {
  test(`counts producer and consumer output against limit ${maxOutputBytes}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), limits: { maxOutputBytes } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());
    const execution = shell.exec('read first < <(echo x); echo "$first"');
    if (maxOutputBytes < 4) await assert.rejects(execution, { name: "ShellLimitError", limit: "maxOutputBytes" });
    else assert.equal((await execution).stdout, "x\n");
  });
}

for (const cancel of [false, true]) {
  test(`cleans up an active producer after ${cancel ? "caller cancellation" : "reader completion"}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    let cleaned = 0;
    shell.register({ name: "produce", async execute(command) {
      command.registerCleanup!(() => { cleaned++; });
      if (cancel) controller.abort(reason);
      else await command.stdout.write(new TextEncoder().encode("record\n"));
      if (!command.signal.aborted) await new Promise<void>(resolve => command.signal.addEventListener("abort", () => resolve(), { once: true }));
      command.signal.throwIfAborted();
      return { exitCode: 0 };
    } });
    const execution = shell.exec('read first < <(produce)', { signal: controller.signal });
    if (cancel) await assert.rejects(execution, error => error === reason);
    else assert.equal((await execution).exitCode, 0);
    assert.equal(cleaned, 1);
  });
}

test("preserves producer cleanup failures after early reader completion", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), limits: { pipeHighWaterMark: 1 } });
  context.after(() => shell.dispose());
  const failure = new Error("producer cleanup failed");
  let cleaned = 0;
  shell.register({ name: "produce", async execute(command) {
    command.registerCleanup!(() => { cleaned++; throw failure; });
    while (true) await command.stdout.write(new TextEncoder().encode("record\n"));
  } });
  await assert.rejects(shell.exec("read first < <(produce)"), error => error === failure);
  assert.equal(cleaned, 1);
});

test("wait reports a producer stopped by its reader as SIGPIPE", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true, limits: { pipeHighWaterMark: 1 } });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());
  const result = await shell.exec('read first < <(while :; do echo record; done); wait "$!"; echo "$?:$first"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "141:record\n", ""]);
});
