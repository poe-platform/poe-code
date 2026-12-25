import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "../../src/contracts/index.js";
import { streamCommands } from "../../src/commands/streams.js";
import { fixture } from "./helpers.js";

for (const [command, flags, expected] of [
  ["cat", [], "raw\n"], ["cat", ["-E"], "raw$\n"],
  ["head", ["-c", "2"], "ra"], ["head", ["-2c"], "ra"],
  ["tail", ["-c", "2"], "w\n"], ["tail", ["-2c"], "w\n"],
  ["wc", ["-c"], "4"], ["wc", ["-l"], "1"],
] as const) test(`${command} ${flags.join(" ")} preserves filename bytes`, async t => {
  const fs = await fixture({ raw: "raw\n", "�": "sentinel", "é": "raw\n", "-é": "raw\n" });
  t.after(() => fs.destroy());
  const definition = streamCommands().find(candidate => candidate.name === command)!;
  const execute = async (name: ShellValue) => {
    const arguments_ = createCommandArguments([...flags, "--", name]);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await definition.execute({
      command, args: arguments_.args, argumentValues: arguments_, cwd: "/work", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource("raw\n"),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  };
  const read = t.mock.method(fs, "read", fs.read);
  const open = t.mock.method(fs, "open", fs.open);
  for (const byte of [255, 254]) {
    const name = shellValueFromBytes(Uint8Array.of(byte));
    const result = await execute(name);
    assert.equal(result.exitCode, 1, result.stdout.toString());
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
    assert.ok(!result.stderr.includes("�"), result.stderr);
  }
  assert.equal(read.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
  const lookup = fs.lookup;
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent,
    name.length === 1 && (name[0] === 255 || name[0] === 254) ? Buffer.from("raw") : name, options));
  for (const bytes of [Buffer.from([255]), Buffer.from([254]), Buffer.from([47, 119, 111, 114, 107, 47, 255]), Buffer.from("é"), Buffer.from("-é"), Buffer.from("-")]) {
    const result = await execute(shellValueFromBytes(bytes));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout, command === "wc"
      ? Buffer.concat([Buffer.from(`${expected} `), bytes, Buffer.from("\n")]) : Buffer.from(expected));
  }
  assert.deepEqual(await readFuseFile(fs, "/work/�"), new TextEncoder().encode("sentinel"));
});
