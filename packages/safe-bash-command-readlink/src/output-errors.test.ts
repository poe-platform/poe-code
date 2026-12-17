import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createReadlinkCommand } from "./index.js";

// GNU coreutils 9.10 reports stdout errors independently of operand verbosity.
// The shared command contract maps a broken pipe to status 141 without a diagnostic.
for (const flags of [[], ["-q"], ["-s"], ["-v"]]) {
  for (const code of ["ENOSPC", "EPIPE"] as const) {
    test(`readlink ${flags.join(" ")} stops at stdout ${code}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await symlinkFusePath(fs, "first-target", "/first");
      await symlinkFusePath(fs, "second-target", "/second");
      let readlinks = 0;
      const values = createCommandArguments([...flags, "first", "second"]);
      const writes: string[] = [];
      let stderr = "";
      try {
        const result = await createReadlinkCommand().execute({
          command: "readlink", args: values.args, argumentValues: values, cwd: "/", env: {},
          fs: { ...fs, async readlink(...args) { readlinks++; return fs.readlink(...args); } },
          stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { writes.push(new TextDecoder().decode(bytes)); throw new FsError(code, { syscall: "write" }); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, code === "EPIPE" ? 141 : 1);
        assert.equal(stderr, code === "EPIPE" ? "" : "readlink: ENOSPC: no space left on device, write\n");
        assert.deepEqual(writes, ["first-target\n"]);
        assert.equal(readlinks, 1, "later operands must not be read after a failed write");
      } finally {
        await fs.destroy();
      }
    });
  }
}
