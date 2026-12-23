import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// Recorded GNU coreutils 9.4 headers; counts use an 8192-byte VFS mount.
// Larger sizes exercise the successive division and rounding rules in df.c.
for (const [flags, header, counts] of [
  [["-B512"], "512B-blocks", ["16", "4", "12"]],
  [["-B1024"], "1K-blocks", ["8", "2", "6"]],
  [["-B1000"], "1kB-blocks", ["9", "3", "7"]],
  [["-B1500"], "1.5kB-blocks", ["6", "2", "5"]],
  [["-B2K"], "2K-blocks", ["4", "1", "3"]],
  [["-B1M"], "1M-blocks", ["1", "1", "1"]],
  [["-B128000"], "128kB-blocks", ["1", "1", "1"]],
  [["-B1024000"], "1.1MB-blocks", ["1", "1", "1"]],
  [["-B999999"], "1MB-blocks", ["1", "1", "1"]],
  [["-PB512"], "512-blocks", ["16", "4", "12"]],
] as const) {
  for (const mode of ["async", "sync"] as const) {
    test(`${mode} df formats block header for ${flags.join(" ")}`, async () => {
      const command = createDfCommand({
        mounts: [{ source: "disk", fstype: "vfs", target: "/", totalBytes: 8192,
          usedBytes: 2048, totalInodes: 10, usedInodes: 2 }],
        limits: { maxVisitedEntries: 1 },
      });
      const args = [...flags, "/"];
      const env = { LC_ALL: "C" };
      let stdout = "";
      if (mode === "sync") {
        stdout = evalSyncDf(args, "/", env,
          () => ({ type: "directory", size: 0 }), command.execute)!;
      } else {
        const fs = createMemoryFuseFileSystem();
        let stderr = "";
        try {
          const result = await command.execute({
            command: "df", args, cwd: "/", env, fs,
            stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0);
          assert.equal(stderr, "");
        } finally { await fs.destroy(); }
      }
      const [heading, row] = stdout.trim().split("\n").map(line => line.split(" ").filter(Boolean));
      assert.equal(heading![1], header);
      assert.deepEqual(row, ["disk", ...counts, "25%", "/"]);
    });
  }
}
