import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// GNU coreutils 9.7 df.c applies environment sizing only after option parsing,
// when neither an explicit size nor -P was selected. Counts use a configured VFS.
const cases: { name: string; args: string[]; env: Record<string, string>; header: string; counts: string[] }[] = [
  ...["DF_BLOCK_SIZE", "BLOCK_SIZE", "BLOCKSIZE"].flatMap(variable => [
    { name: `${variable} ignored by -P`, args: ["-P"], env: { [variable]: "1M" }, header: "1024-blocks", counts: ["8", "2", "6"] },
    { name: `${variable} retained without -P`, args: [], env: { [variable]: "1M" }, header: "1M-blocks", counts: ["1", "1", "1"] },
  ]),
  { name: "long portability ignores human environment", args: ["--portability"], env: { DF_BLOCK_SIZE: "human-readable" }, header: "1024-blocks", counts: ["8", "2", "6"] },
  { name: "clustered portability ignores SI environment", args: ["-aP"], env: { BLOCK_SIZE: "si" }, header: "1024-blocks", counts: ["8", "2", "6"] },
  { name: "POSIX portability keeps 512-byte default", args: ["-P"], env: { DF_BLOCK_SIZE: "1M", POSIXLY_CORRECT: "" }, header: "512-blocks", counts: ["16", "4", "12"] },
  { name: "environment precedes POSIX default without portability", args: [], env: { DF_BLOCK_SIZE: "1M", POSIXLY_CORRECT: "" }, header: "1M-blocks", counts: ["1", "1", "1"] },
  { name: "DF_BLOCK_SIZE has precedence", args: [], env: { DF_BLOCK_SIZE: "2K", BLOCK_SIZE: "1M", BLOCKSIZE: "1G" }, header: "2K-blocks", counts: ["4", "1", "3"] },
  ...[["-B2K", "-P"], ["-P", "--block-size=2K"]].map(args => ({ name: `explicit size ${args.join(" ")}`, args, env: { DF_BLOCK_SIZE: "1M" }, header: "2048-blocks", counts: ["4", "1", "3"] })),
  ...[["-hP"], ["-P", "--human-readable"]].map(args => ({ name: `explicit human size ${args.join(" ")}`, args, env: { DF_BLOCK_SIZE: "1M" }, header: "Size", counts: ["8.0K", "2.0K", "6.0K"] })),
  { name: "explicit kilobytes", args: ["-Pk"], env: { DF_BLOCK_SIZE: "1M" }, header: "1024-blocks", counts: ["8", "2", "6"] },
  // Recorded GNU coreutils headers; numeric cells use the configured mount below.
  ...[["-Pm"], ["-mP"], ["-PB1M"], ["-B1M", "--portability"]].map(args => ({
    name: `explicit megabytes ${args.join(" ")}`, args: [...args, "/"], env: { LC_ALL: "C" },
    header: "1048576-blocks", counts: ["1", "1", "1"],
  })),
  { name: "explicit 512-byte blocks", args: ["-PB512", "/"], env: { LC_ALL: "C" }, header: "512-blocks", counts: ["16", "4", "12"] },
  { name: "megabytes without portability", args: ["-B1M", "/"], env: { LC_ALL: "C" }, header: "1M-blocks", counts: ["1", "1", "1"] },
  { name: "explicit SI", args: ["-PH"], env: { DF_BLOCK_SIZE: "1M" }, header: "Size", counts: ["8.2k", "2.1k", "6.2k"] },
];

for (const { name, args, env, header, counts } of cases) {
  for (const mode of ["async", "sync"] as const) {
    test(`${mode} df block sizing: ${name}`, async () => {
      const mounts = [{ source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 }];
      const before = structuredClone(mounts);
      const command = createDfCommand({ mounts, limits: { maxVisitedEntries: 1 } });
      let stdout = "", stderr = "";
      if (mode === "async") {
        const result = await command.execute({
          command: "df", args: createCommandArguments(args).args, cwd: "/", env,
          fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(stderr, "");
      } else {
        const output = evalSyncDf(args, "/", env, () => { throw new Error("configured mounts must not inspect files"); }, command.execute);
        assert.notEqual(output, undefined);
        stdout = output!;
      }
      const [heading, row] = stdout.trim().split("\n").map(line => line.split(" ").filter(Boolean));
      assert.equal(heading![1], header);
      assert.deepEqual(row, ["disk", ...counts, "25%", "/"]);
      assert.deepEqual(mounts, before);
    });
  }
}
