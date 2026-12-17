import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createTsortCommand } from "./index.js";

// GNU tsort opens pathname operands; the backend decides whether they are readable.
// Model a FIFO-capable backend without relying on host FIFOs or concurrent writers.
for (const type of ["file", "fifo"] as const) {
  for (const outcome of ["success", "limit", "denied"] as const) {
    test(`tsort ${type} input: ${outcome}`, async t => {
      const memory = createMemoryFuseFileSystem();
      t.after(() => memory.destroy());
      const input = Buffer.from("a b b c\n");
      await writeFuseFile(memory, "/pairs", input);
      let opened = 0, released = 0;
      const fs: FuseFileSystem = {
        root: memory.root,
        destroy: memory.destroy,
        forget: memory.forget,
        access: memory.access,
        read: memory.read,
        opendir: memory.opendir,
        readdir: memory.readdir,
        releasedir: memory.releasedir,
        readlink: memory.readlink,
        async lookup(...args) {
          const entry = await memory.lookup(...args);
          return entry.attr.type === "file" ? { ...entry, attr: { ...entry.attr, type } } : entry;
        },
        async getattr(ino, fh, options) {
          const attr = await memory.getattr(ino, fh, options);
          return attr.type === "file" ? { ...attr, type } : attr;
        },
        async open(ino, options) {
          if (outcome === "denied") throw new FsError("EACCES");
          const handle = await memory.open(ino, options);
          opened++;
          return handle;
        },
        async release(ino, fh) {
          released++;
          await memory.release(ino, fh);
        },
      };
      const values = createCommandArguments(["pairs"]);
      let stdout = "", stderr = "";
      const result = await createTsortCommand({ limits: { maxInputBytes: outcome === "limit" ? 2 : 100 } }).execute({
        command: "tsort", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
        fs, stdin: toByteSource("unused stdin"),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
        exitCode: outcome === "success" ? 0 : 1,
        stdout: outcome === "success" ? "a\nb\nc\n" : "",
        stderr: outcome === "success" ? "" : outcome === "limit"
          ? "tsort: input bytes limit exceeded\n" : "tsort: pairs: read error: Permission denied\n",
      });
      assert.equal(opened, outcome === "denied" ? 0 : 1);
      assert.equal(released, opened);
      assert.deepEqual(await readFuseFile(memory, "/pairs"), new Uint8Array(input));
    });
  }
}
