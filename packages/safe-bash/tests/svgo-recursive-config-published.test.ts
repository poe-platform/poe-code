import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("bundled svgo discovers nested SVGs with config recursion", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = "<svg><!-- remove --><text>é</text></svg>";
  let stdout = "", stderr = "";
  try {
    await mkdirFusePath(fs, "/assets/sub/deep", { recursive: true });
    await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode("export default {recursive:true}"));
    const selected = ["/assets/a.svg", "/assets/sub/b.svg", "/assets/sub/deep/c.svg"];
    const unchanged = ["/sibling.svg", "/assets/sub/keep.txt"];
    for (const path of [...selected, ...unchanged])
      await writeFuseFile(fs, path, new TextEncoder().encode(source));
    const result = await createSvgoCommand().execute({
      command: "svgo", args: createCommandArguments(["-q", "-f", "assets"]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
    for (const path of selected)
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "<svg><text>é</text></svg>", path);
    for (const path of unchanged)
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), source, path);
  } finally { await fs.destroy(); }
});
