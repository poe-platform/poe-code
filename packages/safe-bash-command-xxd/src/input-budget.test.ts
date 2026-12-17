import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

const bytes = new TextEncoder().encode("hello world\n");
for (const factory of [createXxdCommand]) {
  for (const args of [[], ["-r", "-b"], ["-i", "-b", "-t"]]) {
  for (const mode of ["stdin", "file"] as const) {
    for (const maximum of [0, bytes.length - 1, bytes.length, Infinity]) {
      test(`${factory.name} ${args.join(" ")} checks ${mode} input against ${maximum} bytes`, async () => {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input", bytes);
        const failure = Object.assign(new Error("input budget exceeded"), { name: "BudgetExceededError" });
        const totals: number[] = [];
        const context: CommandContext = {
          command: "xxd", args: createCommandArguments([...args, ...(mode === "stdin" ? [] : ["/input"])]).args,
          cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
          stdin: (async function* () { yield bytes.subarray(0, 2); yield bytes.subarray(2); })(),
          stdout: { async write() {} }, stderr: { async write() {} },
          inputBudget: { maxBytes: maximum, check(total) { totals.push(total); if (total > maximum) throw failure; } },
        };
        if (maximum < bytes.length) await assert.rejects(async () => factory().execute(context), error => error === failure);
        else {
          assert.equal((await factory().execute(context)).exitCode, 0);
          assert.equal(totals.at(-1), bytes.length);
        }
      });
    }
    for (const name of ["BudgetExceededError", "AbortError"]) {
      test(`${factory.name} ${args.join(" ")} propagates ${name} from ${mode}`, async () => {
        const failure = Object.assign(new Error(name), { name });
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input", bytes);
        fs.read = async () => { throw failure; };
        const context: CommandContext = {
          command: "xxd", args: createCommandArguments([...args, ...(mode === "stdin" ? [] : ["/input"])]).args,
          cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { yield await Promise.reject<Uint8Array>(failure); } },
          stdout: { async write() {} }, stderr: { async write() {} },
        };
        await assert.rejects(async () => factory().execute(context), error => error === failure);
      });
    }
  }
}
}
