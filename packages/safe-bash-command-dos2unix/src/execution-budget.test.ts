import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createDos2unixCommand, createUnix2dosCommand } from "./index.js";

for (const factory of [createDos2unixCommand, createUnix2dosCommand]) {
  for (const budget of ["absent", "accept", "refuse"] as const) {
    test(`${factory().name} honors ${budget} caller budget`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const reason = new Error("caller budget refused");
      let checks = 0, reads = 0;
      const output: number[] = [];
      const command = factory();
      const context: CommandContext = {
        command: command.name, args: [], cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          for (const chunk of ["abcd", "efgh", "\r\n"]) {
            reads++;
            yield new TextEncoder().encode(chunk);
          }
        } },
        stdout: { async write(bytes) { output.push(...bytes); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
        ...(budget === "absent" ? {} : { checkBudget() {
          assert.equal(this, context);
          checks++;
          if (budget === "refuse") throw reason;
        } }),
      };
      if (budget === "refuse") {
        await assert.rejects(async () => command.execute(context), error => error === reason);
        assert.equal(checks, 1);
        assert.equal(reads, 0);
        assert.deepEqual(output, []);
      } else {
        assert.equal((await command.execute(context)).exitCode, 0);
        assert.equal(reads, 3);
        assert.equal(new TextDecoder().decode(Uint8Array.from(output)), command.name === "dos2unix" ? "abcdefgh\n" : "abcdefgh\r\n");
        assert.equal(checks > 0, budget === "accept");
      }
    });
  }
}
