import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import { createSortCommand } from "./index.js";

for (const allowanceKnown of [false, true]) {
  for (const [label, flags, input, fragments, limits] of [
    ["ordinary", [], "b\na\n", ["a", "\n", "b", "\n"], [0, 1, 2, 3, 4, 6]],
    ["unique", ["-u"], "b\na\nb\na\n", ["a", "\n", "b", "\n"], [0, 1, 2, 3, 4, 6]],
    ["NUL", ["-z"], "b\0a\0", ["a", "\0", "b", "\0"], [0, 1, 2, 3, 4, 6]],
    ["merge", ["-m"], "a\nb\n", ["a", "\n", "b", "\n"], [1, 2, 3, 4]],
    ["batch boundary", [], "b".repeat(16384) + "\na\n", ["a", "\n", "b".repeat(16384), "\n"], [16383, 16384, 16385, 16386, 16387]],
    ["large record", [], "b".repeat(20000) + "\na\n", ["a", "\n", "b".repeat(16384), "b".repeat(3616), "\n"], [2, 16384, 16386, 20001, 20002, 20003]],
    ["short writes", [], "bbbb\naaaa\n", ["aaaa", "\n", "bbbb", "\n"], [3, 4, 5, 8, 9, 10]],
  ] as const) test(`sort -o preserves ${label} quota prefixes: known allowance=${allowanceKnown}`, async t => {
    for (const limit of limits) {
      const fs = createMemoryFuseFileSystem();
      const cleanups: (() => void | Promise<void>)[] = [];
      const refused = new FsError("EFBIG", { message: "output limit exceeded" });
      const errors: Uint8Array[] = [];
      const context: CommandContext = {
        command: "sort", args: [...flags, "-o", "/output", "/input"], fs, cwd: "/", env: { LC_ALL: "C" },
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() { assert.fail("named output reached stdout"); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); },
        onInternalError(error) { throw error; },
      };
      let charged = 0;
      bindFileOutputBudget(context, sink => sink, async (bytes, write) => {
        if (bytes.length > limit - charged) throw refused;
        const count = await write();
        charged += count;
        return count;
      }, allowanceKnown ? () => limit - charged : undefined);
      await writeFuseFile(fs, "/input", Buffer.from(input));
      await writeFuseFile(fs, "/output", Buffer.from("old output"));
      const { ino } = await statFusePath(fs, "/output");
      const write = fs.write!, release = fs.release;
      let writes = 0, closed = 0;
      fs.write = t.mock.fn(async (node, handle, offset, bytes, options) => {
        writes++;
        return write(node, handle, offset, label === "short writes" ? bytes.subarray(0, 3) : bytes, options);
      });
      t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
        if ((await fs.getattr(args[0])).ino === ino) closed++;
        return release(...args);
      });
      let expected = "";
      for (const fragment of fragments) {
        if (expected.length + fragment.length > limit) break;
        expected += fragment;
      }
      try {
        const executing = Promise.resolve(createSortCommand().execute(context));
        const failed = expected.length < fragments.join("").length;
        assert.equal((await executing).exitCode, failed ? 2 : 0);
        assert.equal(Buffer.concat(errors).toString(), failed ? "sort: EFBIG: output limit exceeded\n" : "");
        assert.equal(charged, expected.length, `quota ${limit}`);
        assert.equal(closed, 1);
        if (allowanceKnown && limit >= 4 && label === "ordinary") assert.equal(writes, 1);
        assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), expected, `quota ${limit}`);
        assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
      } finally {
        for (const cleanup of cleanups) await cleanup();
        await fs.destroy();
      }
    }
  });
}
