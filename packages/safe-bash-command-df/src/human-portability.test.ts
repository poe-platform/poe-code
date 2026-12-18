import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// GNU coreutils 9.7 selects human headers before POSIX headers (df.c HUMAN_MODE).
const cases = [
  ...[
    ["-Ph"], ["-hP"], ["-PH"], ["-HP"],
    ["--portability", "--human-readable"], ["--human-readable", "--portability"],
    ["--portability", "--si"], ["--si", "--portability"],
  ].map(args => ({ args, header: "Filesystem Size Used Avail Use% Mounted on" })),
  ...[["-P"], ["--portability"], ["-Phk"]].map(args => ({
    args, header: "Filesystem 1024-blocks Used Available Capacity Mounted on",
  })),
  { args: ["-iP"], header: "Filesystem Inodes IUsed IFree IUse% Mounted on" },
];

for (const { args, header } of cases) {
  for (const mode of ["async", "sync"] as const) {
    test(`${mode} df headers for ${args.join(" ")}`, async () => {
      const command = createDfCommand({
        mounts: [{ source: "disk", fstype: "vfs", target: "/", totalBytes: 8192,
          usedBytes: 2048, totalInodes: 10, usedInodes: 2 }],
        limits: { maxVisitedEntries: 1 },
      });
      let stdout = "";
      if (mode === "sync") {
        stdout = evalSyncDf(args, "/", {},
          () => { throw new Error("configured mounts must not inspect files"); }, command.execute)!;
      } else {
        const fs = createMemoryFuseFileSystem();
        let stderr = "";
        try {
          const result = await command.execute({
            command: "df", args: createCommandArguments(args).args, cwd: "/", env: {},
            fs, stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0);
          assert.equal(stderr, "");
        } finally {
          await fs.destroy();
        }
      }
      assert.equal(stdout.split("\n")[0]!.split(" ").filter(Boolean).join(" "), header);
    });
  }
}
