import assert from "node:assert/strict";
import test from "node:test";
import { createBytePipe, createCommandArguments } from "../../src/contracts/index.js";
import { createLocaleCommand } from "../../src/commands/locale/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const stream of ["stdout", "stderr"] as const) {
  test(`bundled locale preserves cancellation from ${stream}`, async () => {
    const controller = new AbortController();
    const reason = { cancelled: stream };
    const writes: string[] = [];
    await assert.rejects(async () => createLocaleCommand().execute({
      command: "locale",
      args: createCommandArguments(stream === "stdout" ? ["charmap"] : ["unknown", "charmap"]).args,
      cwd: "/",
      env: { LC_ALL: "C" },
      fs: createMemoryFuseFileSystem(),
      stdin: createBytePipe().readable,
      stdout: { async write() { writes.push("stdout"); } },
      stderr: { async write() { writes.push("stderr"); } },
      [stream]: { async write() {
        writes.push(stream);
        controller.abort(reason);
      } },
      signal: controller.signal,
    }), error => error === reason);
    assert.deepEqual(writes, [stream]);
  });
}
