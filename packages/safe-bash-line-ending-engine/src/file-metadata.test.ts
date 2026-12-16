import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { createLineEndingExecutor } from "./command.js";

async function run(fs: FuseFileSystem, args: string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createLineEndingExecutor("dos2unix", {})({
    command: "dos2unix", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// dos2unix 7.5.x manual: new-file permissions are the input permissions minus
// the caller's umask; old-file permissions are preserved.
// https://dos2unix.sourceforge.io/dos2unix/man1/dos2unix.htm
for (const mask of [undefined, 0o000, 0o022, 0o027, 0o077, 0o777]) {
  for (const newFile of [false, true]) {
    test(`dos2unix file permissions: mask=${mask?.toString(8) ?? "default"}, new-file=${newFile}`, async context => {
      const fs = createMemoryFuseFileSystem();
      context.after(() => fs.destroy());
      if (mask !== undefined) Object.defineProperty(fs, creationUmask, { value: mask });
      await writeFuseFile(fs, "/input", Buffer.from("a\r\n"), { mode: 0o767 });
      assert.deepEqual(await run(fs, newFile ? ["-n", "input", "output"] : ["input"]), {
        exitCode: 0, stdout: "", stderr: newFile
          ? "dos2unix: converting file input to file output in Unix format...\n"
          : "dos2unix: converting file input to Unix format...\n",
      });
      const output = newFile ? "/output" : "/input";
      assert.equal((await statFusePath(fs, output)).mode! & 0o777, newFile ? 0o767 & ~(mask ?? 0o022) : 0o767);
      if (newFile && mask === 0o777) {
        await assert.rejects(readFuseFile(fs, output), { code: "EACCES" });
        await setattrFusePath(fs, output, { mode: 0o600 });
      }
      assert.equal(Buffer.from(await readFuseFile(fs, output)).toString(), "a\n");
      if (newFile) {
        assert.equal((await statFusePath(fs, "/input")).mode! & 0o777, 0o767);
        assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a\r\n");
      }
    });
  }
}

// Atomic publication exposes mode and timestamps, but no owner/group setting.
// Keep the ownership boundary explicit until that provider contract supports it.
for (const owner of ["matching", "uid", "gid"] as const) {
  for (const allow of [false, true]) {
    test(`dos2unix ownership: ${owner}, allow-chown=${allow}`, async context => {
      const memory = createMemoryFuseFileSystem();
      context.after(() => memory.destroy());
      await writeFuseFile(memory, "/input", Buffer.from("a\r\n"));
      let publications = 0;
      const fs = { ...memory,
        async lookup(...args: Parameters<typeof memory.lookup>) {
          const entry = await memory.lookup(...args);
          return owner === "matching" || entry.attr.type !== "file" ? entry
            : { ...entry, attr: { ...entry.attr, [owner]: 123 } };
        },
        async publish(...args: Parameters<NonNullable<typeof memory.publish>>) {
          publications++;
          return memory.publish!(...args);
        },
      };
      const accepted = owner === "matching" || allow;
      assert.deepEqual(await run(fs, [...(allow ? ["--allow-chown"] : []), "input"]), {
        exitCode: accepted ? 0 : 1, stdout: "", stderr: accepted
          ? "dos2unix: converting file input to Unix format...\n"
          : "dos2unix: filesystem cannot preserve input user/group ownership\n",
      });
      assert.equal(publications, accepted ? 1 : 0);
      assert.equal(Buffer.from(await readFuseFile(memory, "/input")).toString(), accepted ? "a\n" : "a\r\n");
      const result = await statFusePath(memory, "/input");
      assert.equal(result.uid, 0);
      assert.equal(result.gid, 0);
    });
  }
}
