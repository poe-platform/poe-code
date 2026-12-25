import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRealpathCommand } from "./index.js";

test("realpath strip rejects final cycles while preserving lexical and dangling paths", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new Uint8Array());
    for (const [path, target] of [["loop", "loop"], ["a", "b"], ["b", "a"], ["dangling", "missing"], ["deep", "missing/child"], ["notdir", "file/child"], ["link", "file"]]) {
      await symlinkFusePath(fs, target!, `/${path}`);
    }
    // Recorded GNU coreutils 9.7/9.10 status and bytes, without host subprocesses.
    for (const path of ["/loop", "/a"]) {
      for (const flag of ["-s", "-Es", "-es", "--strip", "--no-symlinks"]) {
        assert.deepEqual(await run([flag, path]), {
          exitCode: 1, stdout: "", stderr: `realpath: ${path}: Too many levels of symbolic links\n`,
        }, `${flag} ${path}`);
      }
      assert.deepEqual(await run(["-qs", path]), { exitCode: 1, stdout: "", stderr: "" });
      assert.deepEqual(await run(["-ms", path]), { exitCode: 0, stdout: `${path}\n`, stderr: "" });
    }
    for (const path of ["/missing", "/dangling", "/deep", "/notdir", "/link", "/file"]) {
      assert.deepEqual(await run(["-s", path]), { exitCode: 0, stdout: `${path}\n`, stderr: "" });
    }
    assert.deepEqual(await run(["-s", "/loop", "/link"]), {
      exitCode: 1, stdout: "/link\n", stderr: "realpath: /loop: Too many levels of symbolic links\n",
    });
    // Preserve support for acyclic chains; this is not a Linux hop-limit assertion.
    for (let index = 64; index >= 0; index--) {
      await symlinkFusePath(fs, index === 64 ? "file" : `chain${index + 1}`, `/chain${index}`);
    }
    assert.deepEqual(await run(["-s", "/chain0"]), { exitCode: 0, stdout: "/chain0\n", stderr: "" });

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
