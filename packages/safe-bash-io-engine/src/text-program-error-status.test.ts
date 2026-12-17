import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { command, ProgramError } from "./commands/text-programs/shared.js";

for (const asynchronous of [false, true]) {
  test(`text command error statuses and cancellation: async=${asynchronous}`, async () => {
    const abort = new AbortController();
    const values = createCommandArguments([]);
    let stderr = "";
    const context: CommandContext = {
      command: "text", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: abort.signal,
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    };
    for (const error of [new ProgramError("invalid program"), new FsError("EIO", { message: "read failed" })]) {
      const run = () => { if (asynchronous) return Promise.reject(error); throw error; };
      let diagnostic = "";
      for (const custom of [false, true]) {
        stderr = "";
        const definition = command("text", run, custom ? error => error instanceof ProgramError ? 1 : 4 : undefined);
        assert.deepEqual(await definition.execute(context), {
          exitCode: error instanceof ProgramError ? custom ? 1 : 2 : custom ? 4 : 1,
        });
        if (!custom) diagnostic = stderr;
        assert.equal(stderr, diagnostic);
        assert.match(stderr, /^text: .+\n$/u);
      }
    }
    stderr = "";
    const reason = new Error("cancelled");
    const definition = command("text", () => {
      abort.abort(reason);
      if (asynchronous) return Promise.reject(reason);
      throw reason;
    }, () => 4);
    await assert.rejects(async () => definition.execute(context), error => error === reason);
    assert.equal(stderr, "");
  });
}
