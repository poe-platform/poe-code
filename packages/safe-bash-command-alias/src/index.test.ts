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
      assert.equal(stdout, line.repeat(args.length === 2 ? 2 : 1));
      assert.equal(stderr, "");
      assert.deepEqual([...aliases], [["a", "echo 'value'"]]);
    });
  }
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
