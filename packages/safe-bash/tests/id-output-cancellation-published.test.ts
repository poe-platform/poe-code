import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createIdCommand } from "../src/commands/id/index.js";
import { createBytePipe, type CommandContext } from "../src/contracts/index.js";

test("bundled id stops after a sink aborts and preserves the cancellation reason", async () => {
  for (const diagnostic of [true, false]) {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = { cancelled: "output" };
    const stdout: string[] = [], stderr: string[] = [];
    const context: CommandContext = {
      command: "id", args: diagnostic ? ["-u", "absent", "root", "absent2"] : ["-u"],
      cwd: "/", env: {}, fs, signal: controller.signal, stdin: createBytePipe().readable,
      stdout: { async write(bytes) {
        stdout.push(new TextDecoder().decode(bytes));
        controller.abort(reason);
      } },
      stderr: { async write(bytes) {
        stderr.push(new TextDecoder().decode(bytes));
        controller.abort(reason);
      } },
    };
    try {
      await assert.rejects(async () => createIdCommand().execute(context), error => error === reason);
      assert.deepEqual(stderr, diagnostic ? ["id: 'absent': no such user\n"] : []);
      assert.deepEqual(stdout, diagnostic ? [] : ["1000\n"]);
    } finally { await fs.destroy(); }
  }
});
