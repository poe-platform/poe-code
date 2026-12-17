import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createPrintfCommand, createPrintfCommands, printfCommands } from "./index.js";

async function run(command: CommandDefinition, args: string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({command: "printf", args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(new Uint8Array()),
    stdout: {async write(bytes) {stdout.push(bytes.slice());}},
    stderr: {async write(bytes) {stderr.push(bytes.slice());}},
    signal: new AbortController().signal});
  return {...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString()};
}

test("command factories retain formatting and enforce configured allocation limits", async () => {
  assert.equal(createPrintfCommands().length, 1);
  assert.deepEqual(await run(createPrintfCommand(), ["%.0f", "9007199254740993"]),
    {exitCode: 0, stdout: "9007199254740993", stderr: ""});
  for (const format of ["%9s", "%*s", "%.5f"]) {
    const command = createPrintfCommand({limits: {maxWidth: 8, maxPrecision: 4}});
    const result = await run(command, [format, ...(format === "%*s" ? ["9"] : []), "2"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /format width or precision is too large/);
  }
  assert.throws(() => createPrintfCommand({limits: {maxWidth: -1}}), RangeError);
  assert.throws(() => createPrintfCommand({limits: {maxPrecision: Infinity}}), RangeError);
});

test("printf plugin rejects duplicate registration and supports explicit replacement", () => {
  const registry = new CommandRegistry(createPrintfCommands());
  const original = registry.get("printf");
  const host = {commands: registry, use() {}, registerFileSystem() {}};
  assert.throws(() => printfCommands().setup(host), /Command already registered: printf/);
  assert.equal(registry.get("printf"), original);
  printfCommands({replace: true}).setup(host);
  assert.notEqual(registry.get("printf"), original);
  assert.equal(registry.get("printf")?.name, "printf");
});

test("timestamp directives retain strftime widths, case flags and lowercase meridians", async () => {
  // Recorded C-locale Bash strftime results at the Unix epoch in UTC.
  assert.deepEqual(await run(createPrintfCommand(), [
    "%(%5Y|%_5Y|%^B|%#B|%P|%p|%Y-%m-%d|%5EY|%_0_5Y)T", "0"
  ]), {exitCode: 0, stdout: "01970| 1970|JANUARY|JANUARY|am|AM|1970-01-01|01970| 1970", stderr: ""});
});

test("timestamp widths retain the bounded formatter limit", async () => {
  const result = await run(createPrintfCommand(), ["%(%1000001Y)T", "0"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /format width/);
});
