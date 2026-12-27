import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";

test("restoring every nested boundary neither repeats nor loses filesystem writes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/log", new Uint8Array());
  const commands = new CommandRegistry([{ name: "append", execute: async context => {
    const previous = await readFuseFile(context.fs, "/log");
    const next = new TextEncoder().encode(context.args[0] + "\n");
    const bytes = new Uint8Array(previous.length + next.length);
    bytes.set(previous);
    bytes.set(next, previous.length);
    await writeFuseFile(context.fs, "/log", bytes);
    return { exitCode: 0 };
  } }]);
  const source = 'for item in a b c; do if append "$item"; then { append done; }; fi; done';
  let execution = new DurableExecution(source, { commands, fs });
  for (let count = 0; count < 100; count++) {
    const event = await execution.step();
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    if (event.kind === "finished") break;
  }
  assert.equal(execution.executionState, "finished");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "a\ndone\nb\ndone\nc\ndone\n");
  await fs.destroy();
});
