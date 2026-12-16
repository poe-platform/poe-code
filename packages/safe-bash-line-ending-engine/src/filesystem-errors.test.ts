import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { FsError, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createLineEndingExecutor } from "./command.js";

// dos2unix 7.5.2 common.c: filesystem failures set the system-error status (2),
// print the operation error and skip/failed-conversion diagnostic, and continue
// with later operands. -q suppresses these errors and returns zero.
// https://deb.debian.org/debian/pool/main/d/dos2unix/dos2unix_7.5.2.orig.tar.gz
for (const [operation, code, message] of [
  ["lookup", "EACCES", "Permission denied"],
  ["open", "EACCES", "Permission denied"],
  ["read", "EIO", "Input/output error"],
  ["createAnonymous", "ENOSPC", "No space left on device"],
  ["createAnonymous", "ENOENT", "No such file or directory"],
  ["write", "ENOSPC", "No space left on device"],
  ["publish", "EROFS", "Read-only file system"],
] as const) {
  for (const quiet of [false, true]) {
    test(`${operation} ${code}: quiet=${quiet}`, async context => {
      const memory = createMemoryFuseFileSystem();
      context.after(() => memory.destroy());
      await writeFuseFile(memory, "/input", Buffer.from("A\r\n"));
      await writeFuseFile(memory, "/output", Buffer.from("original"));
      await writeFuseFile(memory, "/next", Buffer.from("B\r\n"));
      let failed = false, created = 0, released = 0;
      const stages = new Set<bigint>();
      const fs = new Proxy(memory, { get(target, key) {
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          if (key === operation && !failed && (key !== "lookup" || Buffer.from(args[1] as Uint8Array).toString() === "input")) { failed = true; throw new FsError(code); }
          const result = await Reflect.apply(value, target, args);
          if (key === "createAnonymous") { created++; stages.add(result.ino); }
          if (key === "release" && stages.has(args[0] as bigint)) released++;
          return result;
        };
      } }) as FuseFileSystem;
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createLineEndingExecutor("dos2unix", {})({
        command: "dos2unix", args: [...(quiet ? ["-q"] : []), "-n", "input", "output", "-o", "next"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      const label = operation === "createAnonymous" ? "Failed to open temporary output file" : "input";
      const detail = operation === "lookup" ? "Skipping input, not a regular file." : "problems converting file input to file output";
      assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
        exitCode: quiet ? 0 : 2, stdout: "", stderr: quiet ? "" :
          `dos2unix: ${label}: ${message}\ndos2unix: ${detail}\ndos2unix: converting file next to Unix format...\n`,
      });
      assert.ok(failed);
      assert.equal(released, created, "all anonymous staging handles are released");
      assert.equal(Buffer.from(await readFuseFile(memory, "/input")).toString(), "A\r\n");
      assert.equal(Buffer.from(await readFuseFile(memory, "/output")).toString(), "original");
      assert.equal(Buffer.from(await readFuseFile(memory, "/next")).toString(), "B\n");
      assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "next", "output"]);
    });
  }
}

test("filesystem cancellation keeps the caller's reason and emits no diagnostic", async context => {
  const memory = createMemoryFuseFileSystem();
  context.after(() => memory.destroy());
  const caller = new AbortController();
  const reason = new FsError("EIO");
  const fs = { ...memory, async lookup() { caller.abort(reason); throw reason; } };
  await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})({
    command: "dos2unix", args: ["input"], fs, cwd: "/", env: {}, signal: caller.signal,
    stdin: toByteSource(""), stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  }), error => error === reason);
});
