import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// GNU coreutils 9.7 getopt stops at the first operand when POSIXLY_CORRECT
// exists, including an empty value. Otherwise options may follow operands.
const command = createDfCommand({ mounts: [
  { source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 },
] });

for (const posix of [undefined, "", "1"]) {
  const env: Record<string, string> = posix === undefined ? {} : { POSIXLY_CORRECT: posix };
  const cases = [
    { name: "missing -i after operand", args: ["/", "-i"], inodes: posix === undefined, operands: posix === undefined ? [] : ["-i"], files: [] },
    { name: "existing -i after operand", args: ["/", "-i"], inodes: posix === undefined, operands: posix === undefined ? [] : ["-i"], files: ["-i"] },
    { name: "option before operand", args: ["-i", "/"], inodes: true, operands: [], files: [] },
    { name: "option value before operand", args: ["-t", "vfs", "-i", "/"], inodes: true, operands: [], files: [] },
    { name: "explicit --", args: ["--", "/", "-i"], inodes: false, operands: ["-i"], files: ["-i"] },
    { name: "missing operand after --", args: ["--", "/", "-i"], inodes: false, operands: ["-i"], files: [] },
    { name: "long option after operand", args: ["/", "--inodes"], inodes: posix === undefined, operands: posix === undefined ? [] : ["--inodes"], files: ["--inodes"] },
    { name: "-- after first operand", args: ["/", "--", "-i"], inodes: false, operands: posix === undefined ? ["-i"] : ["--", "-i"], files: ["--", "-i"] },
  ];
  for (const { name, args, inodes, operands, files } of cases) {
    for (const mode of ["async", "sync"] as const) {
      test(`${mode} df option order (${JSON.stringify(posix)}): ${name}`, async () => {
        const missing = operands.filter(operand => !files.includes(operand));
        let stdout = "", stderr = "";
        if (mode === "async") {
          const fs = createMemoryFuseFileSystem();
          for (const file of files) await writeFuseFile(fs, `/${file}`, new Uint8Array());
          const result = await command.execute({
            command: "df", args: createCommandArguments(args).args, cwd: "/", env,
            fs, stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, missing.length ? 1 : 0);
          assert.equal(stderr, missing.map(operand => `df: ${operand}: No such file or directory\n`).join(""));
        } else {
          const inspected: string[] = [];
          const output = evalSyncDf(args, "/", env, path => {
            inspected.push(path);
            return files.includes(path.slice(1)) ? { type: "file", size: 0 } : undefined;
          }, command.execute);
          assert.deepEqual(inspected, operands.map(operand => `/${operand}`));
          if (missing.length) {
            assert.equal(output, undefined, "missing files require asynchronous diagnostics");
            return;
          }
          assert.notEqual(output, undefined);
          stdout = output!;
        }
        const [header, ...rows] = stdout.trim().split("\n").map(line => line.split(" ").filter(Boolean));
        assert.equal(header![1], inodes ? "Inodes" : posix === undefined ? "1K-blocks" : "512B-blocks");
        const counts = inodes ? ["10", "2", "8", "20%"] : posix === undefined ? ["8", "2", "6", "25%"] : ["16", "4", "12", "25%"];
        assert.deepEqual(rows, Array.from({ length: 1 + operands.length - missing.length }, () => ["disk", ...counts, "/"]));
      });
    }
  }
}
