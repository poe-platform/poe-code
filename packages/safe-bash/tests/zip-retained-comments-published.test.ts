import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, setZipEntryComment, writeZipArchive } from "safe-bash-zip-engine/zip-format";
import { zipCommands } from "../src/commands/zip/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

for (const action of ["", "-u", "-f"]) for (const metadata of ["", "-X", "-X-"]) for (const name of ["report.txt", "café.txt"]) {
  test(`pinned ZIP preserves legacy comments through Shell: ${action}, ${metadata}, ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8", TZ: "UTC" } }).use(zipCommands());
    const encoder = new TextEncoder(), limits = settings({}), signal = new AbortController().signal;
    const comment = Uint8Array.of(0x63, 0x61, 0x66, 0x82);
    try {
      const entries = await Promise.all([name, "neighbor.txt"].map(async filename => {
        const entry = await makeZipEntry(filename, encoder.encode("OLD\n"), { modified: new Date("2023-11-14T22:13:20Z"), mode: 0o100640, directory: false, symlink: false }, limits, signal, 0);
        entry.flags = 0;
        return setZipEntryComment(entry, comment, limits);
      }));
      await writeFuseFile(fs, "/archive.zip", await writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal));
      await writeFuseFile(fs, `/${name}`, encoder.encode("UPDATED\n"));
      const result = await shell.exec(`zip -q -0 ${action} ${metadata} archive.zip ${name}`);
      assert.equal(result.exitCode, 0, result.stdout + result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const archive = await readZipArchive(await readFuseFile(fs, "/archive.zip"), limits, signal);
      assert.deepEqual(archive.entries.map(entry => entry.name), [name, "neighbor.txt"]);
      for (const entry of archive.entries) assert.deepEqual(entry.comment, comment);
      assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), encoder.encode("UPDATED\n"));
      assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[1]!, limits, signal), { signal }), encoder.encode("OLD\n"));
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
