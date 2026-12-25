import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createAliasCommand } from "./index.js";

for (const posix of [false, true]) {
  for (const args of [[], ["a"], ["-p"], ["-p", "a"]]) {
    test(`alias formatting: posix=${posix}, args=${JSON.stringify(args)}`, async () => {
      const aliases = new Map([["a", "echo 'value'"]]);
      let stdout = "";
      let stderr = "";
      const command = createAliasCommand({ aliases, posix });
      const context = { args, signal: new AbortController().signal,
        stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      } as CommandContext;
      assert.equal((await command.execute(context)).exitCode, 0);
      const prefix = posix && !args.includes("-p") ? "" : "alias ";
      const line = `${prefix}a='echo '\\''value'\\'''\n`;
      assert.equal(stdout, line);
      assert.equal(stderr, "");
      assert.deepEqual([...aliases], [["a", "echo 'value'"]]);
    });
  }
}

// Recorded GNU Bash 5.3 output: -p ignores operands after option parsing.
for (const { name, seed, posix, args, output } of [
  { name: "assignments and missing names", seed: { a: "old", b: "keep" }, posix: false,
    args: ["-p", "a=new", "new=value", "missing"], output: "alias a='old'\nalias b='keep'\n" },
  { name: "empty table", seed: {}, posix: false,
    args: ["-p", "new=value"], output: "" },
  { name: "POSIX mode", seed: { a: "old" }, posix: true,
    args: ["-p", "new=value"], output: "alias a='old'\n" },
  { name: "repeated flags", seed: { a: "old", b: "keep" }, posix: false,
    args: ["-pp", "-p", "a"], output: "alias a='old'\nalias b='keep'\n" },
]) {
  test(`alias -p returns after listing: ${name}`, async () => {
    const entries = Object.entries(seed);
    const aliases = new Map(entries);
    let stdout = "";
    let stderr = "";
    const command = createAliasCommand({ aliases, posix });
    const context = { args, signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.equal((await command.execute(context)).exitCode, 0);
    assert.equal(stdout, output);
    assert.equal(stderr, "");
    assert.deepEqual([...aliases], entries);
  });
}

test("alias storage admission leaves existing definitions intact", async () => {
  const aliases = new Map([["a", "old"]]);
  const command = createAliasCommand({ aliases, limits: { maxAliasBytes: 4 } });
  const context = { args: ["a=longer"], signal: new AbortController().signal } as CommandContext;
  await assert.rejects(async () => command.execute(context), /storage limit/);
  assert.deepEqual([...aliases], [["a", "old"]]);
});

test("alias printing round trips embedded single quotes", async () => {
  let stdout = "";
  const command = createAliasCommand({ aliases: new Map([["a", "echo 'value'"]]) });
  const context = { args: ["-p"], signal: new AbortController().signal,
    stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
  } as CommandContext;
  assert.equal((await command.execute(context)).exitCode, 0);
  assert.equal(stdout, "alias a='echo '\\''value'\\'''\n");
});

for (const args of [[], ["-p"], ["--", "-dash", "plain"]]) {
  test(`alias prints replayable option-like names with ${JSON.stringify(args)}`, async () => {
    const aliases = new Map<string, string>();
    const command = createAliasCommand({ aliases });
    let stdout = "";
    let stderr = "";
    const context = {
      args: ["--", "-dash=echo dash", "plain=echo plain"],
      signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.equal((await command.execute(context)).exitCode, 0);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    const definitions = [["-dash", "echo dash"], ["plain", "echo plain"]];
    assert.deepEqual([...aliases], definitions);
    // GNU Bash alias output, including its end-of-options marker.
    assert.equal((await command.execute({ ...context, args })).exitCode, 0);
    assert.equal(stdout, "alias -- -dash='echo dash'\nalias plain='echo plain'\n");
    assert.equal(stderr, "");
    assert.deepEqual([...aliases], definitions);
  });
}
