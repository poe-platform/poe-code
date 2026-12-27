import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// ripgrep 15.1.0: the last require-git switch wins, and configuration
// arguments precede CLI arguments. Each memory filesystem has no parent repo.
for (const repository of [false, true]) {
  for (const listing of [false, true]) {
    for (const [flags, config, requireGit] of [
      [[], "", true],
      [["--require-git"], "", true],
      [["--no-require-git"], "", false],
      [["--no-require-git", "--require-git"], "", true],
      [["--require-git", "--no-require-git"], "", false],
      [["--require-git"], "--no-require-git\n", true],
      [["--no-require-git"], "--require-git\n", false],
    ] as const) {
      test(`rg-require ${repository ? "inside" : "outside"} repository ${listing ? "listing" : "search"}: config=${config.trim()} CLI=${flags.join(" ") || "defaults"}`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, repository ? "/repo/.git" : "/repo", { recursive: true });
          for (const [path, contents] of [
            ["/repo/.gitignore", "*.rs\n"],
            ["/repo/main.rs", "TODO main\n"],
            ["/repo/keep.txt", "TODO keep\n"],
            ["/rgconfig", config],
          ] as const) {
            await writeFuseFile(fs, path, new TextEncoder().encode(contents));
          }
          const values = createCommandArguments([
            "--sort", "path", ...flags, ...(listing ? ["--files"] : ["-H", "TODO"]), ".",
          ]);
          let stdout = "", stderr = "";
          const result = await createRgCommand().execute({
            command: "rg", args: values.args, argumentValues: values, cwd: "/repo", fs,
            env: config ? { RIPGREP_CONFIG_PATH: "/rgconfig" } : {},
            stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          const ignored = repository || !requireGit;
          assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, {
            stdout: listing
              ? "./keep.txt\n" + (ignored ? "" : "./main.rs\n")
              : "./keep.txt:TODO keep\n" + (ignored ? "" : "./main.rs:TODO main\n"),
            stderr: "", exitCode: 0,
          });
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
