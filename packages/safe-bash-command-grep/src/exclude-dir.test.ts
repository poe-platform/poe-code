import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGrepCommands } from "./index.js";

for (const suffix of ["", "/", "///"]) {
  for (const operand of ["/dir", "/dir/", "/"]) {
    for (const excluded of ["nested", "dir", "missing"]) {
      test(`grep -r --exclude-dir=${excluded}${suffix} beta ${operand}`, async t => {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/dir/nested", { recursive: true });
          await mkdirFusePath(fs, "/dir/sibling");
          for (const name of ["nested/d.txt", "sibling/e.txt"]) {
            await writeFuseFile(fs, `/dir/${name}`, new TextEncoder().encode("beta\n"));
          }
          const opendir = t.mock.method(fs, "opendir");
          const values = createCommandArguments(["-r", `--exclude-dir=${excluded}${suffix}`, "beta", operand]);
          let stdout = "", stderr = "";
          const result = await createGrepCommands()[0]!.execute({
            command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
            stdin: toByteSource(""), stdinIsDefault: true,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            signal: new AbortController().signal,
          });
          const expected = excluded === "dir" ? "" : excluded === "nested"
            ? "/dir/sibling/e.txt:beta\n"
            : "/dir/nested/d.txt:beta\n/dir/sibling/e.txt:beta\n";
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: expected ? 0 : 1, stdout: expected, stderr: "" });
          const directories = excluded === "dir" ? 0 : excluded === "nested" ? 2 : 3;
          assert.equal(opendir.mock.callCount(), directories + (operand === "/" ? 1 : 0), "excluded directories must not be opened");
        } finally { await fs.destroy(); }
      });
    }
  }
}
