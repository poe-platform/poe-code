import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

for (const name of ["less", "more"] as const) {
  for (const { label, stdin, first, input, maxBytes, sizes, totals, rejects } of [
    { label: "oversize file", stdin: "", first: "", input: "abcdef", maxBytes: 2, sizes: [3], totals: [3], rejects: true },
    { label: "mixed stdin and files", stdin: "a", first: "b", input: "abcdef", maxBytes: 4, sizes: [4, 3, 3], totals: [1, 2, 5], rejects: true },
    { label: "exact allowance", stdin: "a", first: "", input: "bc", maxBytes: 3, sizes: [3, 1], totals: [1, 3], rejects: false },
    { label: "exhausted allowance", stdin: "ab", first: "", input: "cdef", maxBytes: 2, sizes: [1], totals: [2, 3], rejects: true },
    { label: "empty file at zero allowance", stdin: "", first: "", input: "", maxBytes: 0, sizes: [1], totals: [], rejects: false },
    { label: "multiple read windows", stdin: "", first: "", input: "a".repeat(65540), maxBytes: 65537, sizes: [65536, 2], totals: [65536, 65538], rejects: true },
  ]) {
    test(`${name} bounds formatted reads by remaining host allowance: ${label}`, async t => {
      const memory = createMemoryFuseFileSystem();
      t.after(() => memory.destroy());
      await writeFuseFile(memory, "/input", new TextEncoder().encode(input));
      if (first) await writeFuseFile(memory, "/first", new TextEncoder().encode(first));
      const reads: number[] = [], consumed: number[] = [];
      const output: Uint8Array[] = [];
      let releases = 0;
      const failure = new Error("host input budget exceeded");
      const context: CommandContext = {
        command: name, args: ["-N", ...(stdin ? ["-"] : []), ...(first ? ["/first"] : []), "/input"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        fs: {
          ...memory,
          async read(...args) {
            reads.push(args[3]);
            return memory.read(...args);
          },
          async release(...args) {
            releases++;
            return memory.release(...args);
          },
        },
        stdin: toByteSource(stdin),
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write() { assert.fail("budget failures must propagate unchanged"); } },
        inputBudget: { maxBytes, check(total) {
          consumed.push(total);
          if (total > maxBytes) throw failure;
        } },
      };
      const execute = async () => createPagerCommand(name).execute(context);
      if (rejects) await assert.rejects(execute, error => error === failure);
      else assert.deepEqual(await execute(), { exitCode: 0 });
      assert.deepEqual(reads, sizes);
      assert.deepEqual(consumed, totals);
      assert.equal(releases, first ? 2 : 1);
      if (rejects && !stdin && !first) assert.deepEqual(output, []);
    });
  }
}
