import { readFuseFile, renameFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

const selected = process.env.SAFE_BASH_TEST_OPTIONAL_BUILD;
if (selected !== undefined && selected !== "1") throw new Error("SAFE_BASH_TEST_OPTIONAL_BUILD must be 1 when supplied");

describe("compiled workspace retained output API", { skip: selected === undefined ? "Requires a current build and SAFE_BASH_TEST_OPTIONAL_BUILD=1" : false }, () => {
  test("explicit output API retains the renamed open file", async context => {
    const { Shell } = await import("@poe-platform/safe-bash");
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs/core");
    const { openFileOutput } = await import("@poe-platform/safe-bash/contracts/filesystem-output");
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs });
    context.after(() => shell.dispose());
    shell.register({ name: "retained", async execute(invocation) {
      const output = await openFileOutput(invocation, "/out", { flag: "w" });
      await output.sink.write(Uint8Array.of(97));
      await renameFusePath(fs, "/out", "/moved");
      await output.sink.write(Uint8Array.of(98));
      await output.finish();
      await invocation.stdout.write(await readFuseFile(fs, "/moved"));
      return { exitCode: 0 };
    } });
    const result = await shell.exec("retained");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(97, 98));
    assert.deepEqual(await readFuseFile(fs, "/moved"), Uint8Array.of(97, 98));
    await assert.rejects(statFusePath(fs, "/out"), { code: "ENOENT" });
  });

  for (const reason of [false, 0, "", null]) {
    for (const method of ["getattr", "read", "write", "setattr", "fsync", "data-sync", "seekEnd"] as const) {
      test(`closed workspace descriptor preserves operation cancellation: ${method} ${String(reason)}`, async () => {
        const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs/core");
        const { openFileOutput } = await import("@poe-platform/safe-bash/contracts/filesystem-output");
        const output = await openFileOutput({ fs: createMemoryFuseFileSystem(), signal: new AbortController().signal }, "/out", { flag: "w" });
        const descriptor = output.descriptor;
        assert.ok(descriptor);
        await output.finish();
        const options = { signal: AbortSignal.abort(reason) };
        const operation = () => {
          switch (method) {
            case "getattr": return descriptor.getattr(options);
            case "read": return descriptor.read(0n, 1, options);
            case "write": return descriptor.write(0n, Uint8Array.of(97), options);
            case "setattr": return descriptor.setattr({ size: 0n }, options);
            case "fsync": return descriptor.fsync(false, options);
            case "data-sync": return descriptor.fsync(true, options);
            case "seekEnd": return descriptor.seekEnd(options);
          }
        };
        await assert.rejects(operation, actual => Object.is(actual, reason));
      });
    }
  }
});
