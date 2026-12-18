import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createCalCommand, createNcalCommand, evalSyncCal } from "./index.js";

for (const [name, args] of [
  ["cal", ["-n", "2", "9", "2026"]],
  ["ncal", ["-A", "1", "9", "2026"]],
  ["cal", ["2026"]],
  ["ncal", ["2026"]],
] as const) {
  for (const rejectAt of [1, 2, 3]) {
    test(`${name} ${args.join(" ")} stops at budget checkpoint ${rejectAt}`, async (t) => {
      const reason = { budget: "exhausted" };
      const clock = t.mock.fn(() => new Date("2026-09-26T12:00:00Z"));
      // Both renderers pad weekday and day cells; record whether rendering continues.
      const padding = t.mock.method(String.prototype, "padStart");
      const write = t.mock.fn(async (_bytes: Uint8Array) => {});
      let checks = 0;
      let paddingAtRejection = 0;
      const command = (name === "ncal" ? createNcalCommand : createCalCommand)({ clock });
      await assert.rejects(async () => command.execute({
        command: name, args: createCommandArguments(args).args, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
        stdout: { write }, stderr: { write }, signal: new AbortController().signal,
        checkBudget() {
          checks++;
          if (checks === rejectAt) {
            paddingAtRejection = padding.mock.callCount();
            throw reason;
          }
        },
      }), error => error === reason);
      assert.equal(checks, rejectAt);
      assert.equal(write.mock.callCount(), 0);
      assert.equal(padding.mock.callCount(), paddingAtRejection);
      if (rejectAt === 1) assert.equal(clock.mock.callCount(), 0);
      if (rejectAt <= 2) assert.equal(paddingAtRejection, 0);
      else assert.ok(paddingAtRejection > 0, "the first month or annual row rendered before rejection");
    });
  }

  test(`${name} ${args.join(" ")} renders normally without a budget hook`, async () => {
    let stdout = "";
    let stderr = "";
    const command = (name === "ncal" ? createNcalCommand : createCalCommand)();
    const result = await command.execute({
      command: name, args: createCommandArguments(args).args, cwd: "/",
      env: { SOURCE_DATE_EPOCH: "0" },
      fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.equal(stdout, evalSyncCal(name, args, "0") + "\n");
  });
}
