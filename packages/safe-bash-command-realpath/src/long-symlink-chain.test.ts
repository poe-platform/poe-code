import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, readlinkFusePath, realpathFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRealpathCommand } from "./index.js";

// GNU coreutils 9.7 canonicalization accepts acyclic chains beyond the
// filesystem's 40-link traversal limit; -e still requires the final entry.
test("realpath -e resolves long acyclic chains and rejects missing targets and cycles", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/target", new TextEncoder().encode("unchanged"));
    for (let index = 40; index >= 0; index--) {
      await symlinkFusePath(fs, index === 40 ? "target" : `link${index + 1}`, `/link${index}`);
    }
    await symlinkFusePath(fs, "missing", "/dangling");
    await symlinkFusePath(fs, "cycle-b", "/cycle-a");
    await symlinkFusePath(fs, "cycle-a", "/cycle-b");

    // Verify the published SafeFS pin really has the reported traversal limit.
    await assert.rejects(realpathFusePath(fs, "/link0"), { code: "ELOOP" });
    for (const args of [["-E", "/link0"], ["-e", "/link1"], ["-e", "/link0"], ["--canonicalize-existing", "/link0"]]) {
      assert.deepEqual(await run(args), { exitCode: 0, stdout: "/target\n", stderr: "" }, args.join(" "));
    }
    for (const [path, message] of [["/dangling", "No such file or directory"], ["/cycle-a", "Too many levels of symbolic links"], ["/link0/", "Not a directory"]]) {
      const result = await run(["-e", path!]);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `realpath: ${path}: ${message}\n`);
    }
    assert.deepEqual(await run(["-e", "-q", "/cycle-a"]), { exitCode: 1, stdout: "", stderr: "" });
    assert.equal(await readlinkFusePath(fs, "/link0"), "link1");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "unchanged");

    async function run(args: string[]) {
      const values = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await createRealpathCommand().execute({
        command: "realpath", args: values.args, argumentValues: values, cwd: "/", env: {},
        fs, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { exitCode: result.exitCode, stdout, stderr };
    }
  } finally { await fs.destroy(); }
});
