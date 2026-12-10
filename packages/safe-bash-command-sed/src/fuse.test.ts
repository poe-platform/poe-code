import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

for (const args of [["-i", "s/old/new/", "/file"], ["s/old/new/w /written", "/file"]]) {
  test(`sed edits files through native inode operations: ${args.join(" ")}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new TextEncoder().encode("old\n"));
    const fs = memory;
    let stderr = "";
    try {
      const result = await createSedCommand().execute({ command: "sed", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(memory, args[0] === "-i" ? "/file" : "/written")), "new\n");
    } finally { await fs.destroy(); }
  });
}
