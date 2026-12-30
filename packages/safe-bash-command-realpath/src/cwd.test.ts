import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRealpathCommand } from "./index.js";

// GNU coreutils 9.12 starts relative operands at the physical working directory,
// even when PWD names a symlink and operand traversal is logical or stripped.
for (const cwd of ["/work/current", "/work/a/deep"]) {
  for (const [args, expected] of [
    [["-L", "../report"], "/work/a/report\n"],
    [["-s", "../report"], "/work/a/report\n"],
    [["-mL", "../report"], "/work/a/report\n"],
    [["-P", "../report"], "/work/a/report\n"],
    [["--relative-to=.", "../report"], "../report\n"],
    [["-L", "/work/current/../report"], "/work/report\n"],
    [["-s", "/work/current/../report"], "/work/report\n"],
    [["-L", "--relative-base=..", "../report"], "report\n"],
    [["-s", "--relative-base=..", "../report"], "report\n"],
  ] as const) {
    test(`realpath ${args.join(" ")} from ${cwd}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const path of ["/work", "/work/a", "/work/a/deep"]) await mkdirFusePath(fs, path);
        await writeFuseFile(fs, "/work/report", new TextEncoder().encode("logical parent"));
        await writeFuseFile(fs, "/work/a/report", new TextEncoder().encode("physical parent"));
        await symlinkFusePath(fs, "a/deep", "/work/current");
        const values = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = await createRealpathCommand().execute({
          command: "realpath", args: values.args, argumentValues: values, cwd,
          env: { LC_ALL: "C.UTF-8", PWD: "/work/current" },
          fs, stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
          exitCode: 0, stdout: expected, stderr: "",
        });
      } finally { await fs.destroy(); }
    });
  }
}
