import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { getEnvironmentValue, shellValueBytes, type ShellValue } from "../../src/contracts/value.js";
import { setup } from "./helpers.js";

const exports = String.raw`export RAW=$'\xff' SECOND=$'\xfe' UTF8='é' EMPTY='' TEXT='�';`;
const names = ["RAW", "SECOND", "UTF8", "EMPTY", "TEXT"];
const expected = [[255], [254], [195, 169], [], [239, 191, 189]];

test("custom shebang interpreter retains exact exported values and isolates its environment", async t => {
  const { shell, fs, commands } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/script", Buffer.from("#!/bin/probe\n"), { mode: 0o755 });
  let originals: (ShellValue | undefined)[] | undefined;
  let calls = 0;
  commands.register({ name: "probe", async execute(context) {
    const values = names.map(name => getEnvironmentValue(context.env, name));
    if (!originals) originals = values;
    for (const [index, value] of values.entries()) {
      assert.strictEqual(value, originals[index]);
      assert.deepEqual([...shellValueBytes(value!)], expected[index]);
    }
    assert.equal(context.env.RAW, context.env.SECOND);
    assert.equal(context.env.RAW, context.env.TEXT);
    await context.stdout.write(shellValueBytes(values[0]!));
    if (context.args[0] === "/script") {
      context.env.RAW = "child";
      delete context.env.SECOND;
    }
    calls++;
    return { exitCode: 0 };
  } });
  const result = await shell.exec(`${exports} probe; /script; probe`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual([...result.stdoutBytes], [255, 255, 255]);
  assert.equal(calls, 3);
});

test("env shebang stage retains owned values before the env command executes", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/script", Buffer.from("#!/usr/bin/env missing-interpreter\n"), { mode: 0o755 });
  let originals: (ShellValue | undefined)[] = [];
  let observed = 0;
  shell.use(async (context, next) => {
    if (context.command === "/script") originals = names.map(name => getEnvironmentValue(context.env, name));
    if (context.command !== "env") return next();
    for (const [index, name] of names.entries()) {
      const value = getEnvironmentValue(context.env, name)!;
      assert.strictEqual(value, originals[index]);
      assert.deepEqual([...shellValueBytes(value)], expected[index]);
    }
    observed++;
    await context.stdout.write(shellValueBytes(getEnvironmentValue(context.env, "RAW")!));
    return { exitCode: 0 };
  });
  const result = await shell.exec(`${exports} /script`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual([...result.stdoutBytes], [255]);
  assert.equal(observed, 1);
});

for (const mutation of ["preserve", "replace", "remove", "reinsert"] as const) {
  test(`shell shebang preserves child values and parent isolation after middleware ${mutation}`, async t => {
    const { shell, fs, commands } = setup();
    t.after(() => shell.dispose());
    commands.register(basicCommands().find(command => command.name === "printf")!);
    const print = 'printf "[%s][%s][%s][%s][%s]" "${RAW-absent}" "$SECOND" "$UTF8" "$EMPTY" "$TEXT"';
    await writeFuseFile(fs, "/script", Buffer.from(`#!/usr/bin/env sh\n${print}; RAW=child; unset SECOND\n`), { mode: 0o755 });
    let observed = 0;
    shell.use((context, next) => {
      if (context.command === "sh") {
        assert.deepEqual([...shellValueBytes(getEnvironmentValue(context.env, "RAW")!)], [255]);
        if (mutation === "remove" || mutation === "reinsert") delete context.env.RAW;
        if (mutation === "replace" || mutation === "reinsert") context.env.RAW = "�";
        observed++;
      }
      return next();
    });
    const result = await shell.exec(`${exports} /script; ${print}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const raw = mutation === "preserve" ? [255] : [...Buffer.from(mutation === "remove" ? "absent" : "�")];
    const tail = [93, 91, 254, 93, 91, 195, 169, 93, 91, 93, 91, 239, 191, 189, 93];
    assert.deepEqual([...result.stdoutBytes], [91, ...raw, ...tail, 91, 255, ...tail]);
    assert.equal(observed, 1);
  });
}

for (const status of [0, 7]) {
  test(`completed shebang children release retained byte reservations (status=${status})`, async t => {
    const { shell, fs, commands } = setup({ limits: { maxExpansionBytes: 1024, maxExpansionFields: 64 } });
    t.after(() => shell.dispose());
    await writeFuseFile(fs, "/script", Buffer.from("#!/bin/probe\n"), { mode: 0o755 });
    let calls = 0;
    commands.register({ name: "probe", execute(context) {
      assert.deepEqual([...shellValueBytes(getEnvironmentValue(context.env, "RAW")!)], [255]);
      calls++;
      return { exitCode: status };
    } });
    const control = await shell.exec(String.raw`export RAW=$'\xff'; probe; unset RAW; `.repeat(32));
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(calls, 32);
    calls = 0;
    const result = await shell.exec(String.raw`export RAW=$'\xff'; /script; unset RAW; `.repeat(32));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(calls, 32);
  });
}

test("cancelled shebang children release ownership without cancelling their parent", async t => {
  const { shell, fs, commands } = setup({ limits: { maxExpansionBytes: 1024, maxExpansionFields: 64 } });
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/script", Buffer.from("#!/bin/probe\n"), { mode: 0o755 });
  const reason = Object.freeze({ cancelled: true });
  let controller: AbortController;
  let cleanups = 0;
  commands.register({ name: "probe", execute(context) {
    assert.deepEqual([...shellValueBytes(getEnvironmentValue(context.env, "RAW")!)], [255]);
    context.registerCleanup!(() => { cleanups++; });
    controller.abort(reason);
    return { exitCode: 0 };
  } });
  commands.register({ name: "driver", async execute(context) {
    controller = new AbortController();
    await assert.rejects(context.invoke!("/script", [], { signal: controller.signal }), error => error === reason);
    assert.equal(context.signal.aborted, false);
    assert.deepEqual([...shellValueBytes(getEnvironmentValue(context.env, "RAW")!)], [255]);
    return { exitCode: 0 };
  } });
  const result = await shell.exec(String.raw`export RAW=$'\xff'; driver; unset RAW; `.repeat(32));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(cleanups, 32);
});
