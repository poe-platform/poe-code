import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts/errors";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { idCommands } from "../../src/commands/id/index.js";

test("id bounds account reads through the bundled command", async t => {
  for (const path of ["/etc/passwd", "/etc/group"]) {
    const command = path === "/etc/passwd" ? "id -un" : "id -gn";
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/etc", { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode("oversized"));
    let readBytes = 0;
    const shell = new Shell({ fs: { ...fs, async read(...args: Parameters<typeof fs.read>) {
      const bytes = await fs.read(...args);
      readBytes += bytes.byteLength;
      return bytes;
    } } }).use(idCommands({ limits: { maxPasswdBytes: 2 } }));
    t.after(() => shell.dispose());
    assert.partialDeepStrictEqual(await shell.exec(command), {
      exitCode: 1, stdout: "", stderr: `id: ${path} exceeds size limit\n`,
    });
    assert.equal(readBytes, 0);
    await writeFuseFile(fs, path, new TextEncoder().encode("#\n"));
    assert.partialDeepStrictEqual(await shell.exec(command), { exitCode: 0, stdout: "sandbox\n", stderr: "" });
  }
});


test("published id skips account files for process IDs and context", async t => {
  const fs = createMemoryFuseFileSystem();
  let lookups = 0;
  const shell = new Shell({ fs: { ...fs, async lookup() {
    lookups++;
    throw new FsError("EACCES");
  } } }).use(idCommands({ euid: 2000, context: "test_context" }));
  t.after(() => shell.dispose());
  assert.partialDeepStrictEqual(await shell.exec("id -u && id -Z"), {
    exitCode: 0, stdout: "2000\ntest_context\n", stderr: "",
  });
  assert.equal(lookups, 0);
});

test("published id resolves numeric IDs and usernames without reading groups", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc", { recursive: true });
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:2000:20::/:/bin/sh\n"));
  let groupLookups = 0;
  const shell = new Shell({ fs: { ...fs,
    async lookup(...args: Parameters<typeof fs.lookup>) {
      if (new TextDecoder().decode(args[1]) === "group") {
        groupLookups++;
        throw new FsError("EACCES");
      }
      return fs.lookup(...args);
    },
  } }).use(idCommands({ uid: 2000 }));
  t.after(() => shell.dispose());
  assert.partialDeepStrictEqual(await shell.exec("id -g alice && id -un alice && id -un"), {
    exitCode: 0, stdout: "20\nalice\nalice\n", stderr: "",
  });
  assert.equal(groupLookups, 0);
});
