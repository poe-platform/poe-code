import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createJoinCommand } from "./index.js";

// Recorded GNU coreutils 9.4 / 9.12 results, LC_ALL=C (2026-12-30).
// Both leave unread input after the default warning; libc read-ahead differs,
// so only output/diagnostics/status and stopping before EOF are contractual.
for (const side of [1, 2]) for (const separator of ["\n", "\0"]) {
  for (const chunkSize of [257, 65536]) for (const mode of [
    "default", "ordered", "unpaired", "only-unpaired", "other-unpaired", "only-other-unpaired", "check", "nocheck",
  ]) {
    test(`join tail: operand ${side}, ${separator === "\0" ? "NUL" : "LF"}, ${chunkSize} bytes, ${mode}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/other", Buffer.from(`a O${separator}b P${separator}`));
      const ordered = mode === "ordered";
      const third = ordered ? "d E" : "b B";
      const tail = `e remaining-payload-0123456789${separator}`.repeat(8192);
      const input = Buffer.from(`a A${separator}d D${separator}${third}${separator}${tail}`);
      let bytesRead = 0, reads = 0, eof = false, closed = false, live = 0;
      const stdin = (async function* () {
        try {
          while (bytesRead < input.length) {
            const start = bytesRead;
            bytesRead = Math.min(input.length, start + chunkSize);
            reads++;
            yield input.subarray(start, bytesRead);
          }
          eof = true;
        } finally { closed = true; }
      })();
      const requested = mode === "unpaired" || mode === "only-unpaired";
      const otherRequested = mode === "other-unpaired" || mode === "only-other-unpaired";
      const paired = !mode.startsWith("only-");
      const flags = requested || otherRequested
        ? [`-${paired ? "a" : "v"}${requested ? side : 3 - side}`]
        : mode === "check" ? ["--check-order"] : mode === "nocheck" ? ["--nocheck-order"] : [];
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      const result = await createJoinCommand().execute({
        command: "join", args: [...(separator === "\0" ? ["-z"] : []), ...flags,
          ...(side === 1 ? ["-", "/other"] : ["/other", "-"])],
        cwd: "/", env: { LC_ALL: "C" }, fs, stdin, signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
        memoryBudget: { reserve(size) {
          live += size;
          let released = false;
          return () => { assert.equal(released, false); released = true; live -= size; };
        } },
      });
      const warning = !ordered && mode !== "nocheck";
      assert.equal(result.exitCode, warning ? 1 : 0);
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(
        (paired ? `a ${side === 1 ? "A O" : "O A"}${separator}` : "")
        + (otherRequested ? `b P${separator}` : "")
        + (requested ? `d D${separator}${third}${separator}${tail}` : ""),
      ));
      assert.deepEqual(Buffer.concat(stderr), Buffer.from(warning
        ? "join: -:3: is not sorted: b B\n" + (mode === "check" ? "" : "join: input is not in sorted order\n")
        : ""));
      if (ordered || requested) {
        assert.equal(bytesRead, input.length);
        assert.equal(eof, true);
      } else {
        assert.ok(bytesRead < input.length, `consumed the entire ${input.length}-byte tail`);
        assert.ok(reads < Math.ceil(input.length / chunkSize), `read every source chunk (${reads})`);
        assert.equal(eof, false);
      }
      assert.equal(closed, true);
      assert.equal(live, 0);
    });
  }
}
