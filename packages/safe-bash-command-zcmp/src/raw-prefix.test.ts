import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZcmpCommand } from "./index.js";

for (const size of [64 * 1024, 512 * 1024]) test(`zcmp bounds raw prefix I/O for ${size}-byte operands`, async () => {
  const core = createMemoryFuseFileSystem();
  const first = new Uint8Array(size).fill(65);
  const second = first.slice();
  second[size - 1] = 66;
  await writeFuseFile(core, "/first", first);
  await writeFuseFile(core, "/second", second);
  let reads = 0, writes = 0, stages = 0;
  const fs = { ...core,
    async read(...args: Parameters<typeof core.read>) {
      const bytes = await core.read(...args);
      reads += bytes.length;
      return bytes;
    },
    async write(...args: Parameters<NonNullable<typeof core.write>>) { writes++; return core.write!(...args); },
    async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) { stages++; return core.createAnonymous!(...args); },
  };
  try {
    for (const prefix of [true, false]) {
      reads = 0;
      const args = createCommandArguments([...(prefix ? ["-n1"] : ["-s"]), "first", "second"]);
      let stdout = "", stderr = "";
      const result = await createZcmpCommand({ maxDecodedBytes: 2 * size }).execute({
        command: "zcmp", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, prefix ? 0 : 1, stderr);
      assert.equal(stdout, "");
      assert.equal(stderr, "");
      assert.equal(reads, prefix ? 2 : 2 * size);
      assert.equal(writes, 0);
      assert.equal(stages, 0);
    }
    assert.deepEqual(await readFuseFile(core, "/first"), first);
    assert.deepEqual(await readFuseFile(core, "/second"), second);
  } finally { await core.destroy(); }
});
