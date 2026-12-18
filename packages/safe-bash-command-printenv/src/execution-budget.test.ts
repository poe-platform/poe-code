import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { CommandFailure } from "safe-bash-calendar-engine/time-env/shared";
import { createPrintenvCommand } from "./index.js";

for (const args of [[], ["FIRST", "SECOND"]]) {
  test(`printenv checks the budget between environment entries: ${args.join(" ")}`, async () => {
    const values = createCommandArguments(args);
    const reason = new CommandFailure("budget");
    let reads = 0, diagnostics = "";
    await assert.rejects(async () => createPrintenvCommand().execute({
      command: "printenv", args: values.args, argumentValues: values, cwd: "/",
      env: { get FIRST() { reads++; return "first"; }, get SECOND() { reads++; return "second"; } },
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() { assert.fail("output"); } },
      stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
      checkBudget() { if (reads) throw reason; },
    }), error => error === reason);
    assert.equal(reads, 1);
    assert.equal(diagnostics, "");
  });
}
