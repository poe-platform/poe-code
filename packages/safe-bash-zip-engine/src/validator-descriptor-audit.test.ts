import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { toByteSource, type AdmittedHandles, type CommandContext } from "safe-bash-contracts";
import { DEFAULT_ARCHIVE_LIMITS, type Budget } from "safe-bash-io-engine/commands/archive/internal";
import { spoolZipSource, ZipScope } from "./zip/safety.js";
import { testZipCommand } from "./zip/test-command.js";

test("ZIP validator leases serialize their shared cursor and reject admission after invocation", async () => {
  const backing = new MemoryFileSystem(), fs = backing.fuse!;
  const signal = new AbortController().signal;
  let manager: AdmittedHandles | undefined;
  const context: CommandContext = { fs, command: "zip", args: [], cwd: "/", env: {}, signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    async invoke(_command, _args, overrides) {
      manager = overrides!.admittedHandles!;
      const first = await manager.acquire(2147483647, ["read", "seek"], signal);
      const second = await manager.acquire(2147483647, ["read", "seek"], signal);
      const [a, b] = await Promise.all([first.read!(1, signal), second.read!(1, signal)]);
      assert.deepEqual(a.value, Uint8Array.of(1)); assert.deepEqual(b.value, Uint8Array.of(2));
      const reading = first.read!(1, signal), seeking = second.seek!(0, signal);
      assert.deepEqual((await reading).value, Uint8Array.of(3)); await seeking;
      assert.equal(first.position, 0); assert.equal(second.position, 0);
      await first.close(); await second.close();
      return { exitCode: 0 };
    },
  };
  const scope = new ZipScope(context, DEFAULT_ARCHIVE_LIMITS);
  const spool = await spoolZipSource(scope, "/", toByteSource(Uint8Array.of(1, 2, 3)), 10);
  try {
    await testZipCommand(scope, ["validator", "{}"], spool, { async output() {} } as unknown as Budget, "a.zip", true);
    assert.ok(manager);
    await assert.rejects(manager.acquire(2147483647, ["read"], signal), { code: "EBADF" });
  } finally { await spool.close(); await scope.close(); await fs.destroy(); }
});
