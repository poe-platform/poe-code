import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { fmt } from "../../src/commands/fmt/index.js";

test("bundled fmt SDK admits selected arguments independently of context arguments", async () => {
  for (const options of [{ arguments: [], limits: { maxArguments: 0 } }, { width: 8, limits: { maxArguments: 3 } }]) {
    const carrier = createCommandArguments(["--unknown", "unused", "unused", "unused"]);
    const stdout: number[] = [], stderr: number[] = [];
    let acquired = 0;
    const context: CommandContext = {
      command: "fmt", args: carrier.args, argumentValues: carrier, cwd: "/", env: {},
      signal: new AbortController().signal, fs: createMemoryFuseFileSystem(),
      stdin: { async *[Symbol.asyncIterator]() { acquired++; yield new TextEncoder().encode("a"); } },
      stdout: { async write(bytes) { stdout.push(...bytes); } },
      stderr: { async write(bytes) { stderr.push(...bytes); } },
    };
    assert.equal((await fmt(context, options)).exitCode, 0);
    assert.deepEqual(stdout, [97, 10]);
    assert.deepEqual(stderr, []);
    assert.equal(acquired, 1);
  }
});
