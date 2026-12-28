import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, setZipEntryComment, writeZipArchive } from "safe-bash-zip-engine/zip-format";
import { createZipCommand } from "./index.js";

const encoder = new TextEncoder(), limits = settings({}), signal = new AbortController().signal;
const comments = {
  CP437: Uint8Array.of(0x63, 0x61, 0x66, 0x82),
  Latin1: Uint8Array.of(0x63, 0x61, 0x66, 0xe9),
  ASCII: encoder.encode("comment"),
  UTF8: encoder.encode("café"),
  empty: new Uint8Array(),
};

for (const action of [[], ["-u"], ["-f"]]) for (const metadata of [[], ["-X"], ["-X-"]]) {
  for (const level of [0, 6]) for (const name of ["report.txt", "café.txt"]) for (const [encoding, comment] of Object.entries(comments)) {
    test(`zip retains ${encoding} comment: ${name}, ${action[0] ?? "replace"}, ${metadata[0] ?? "default"}, level=${level}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const attributes = { modified: new Date("2023-11-14T22:13:20Z"), mode: 0o100640, directory: false, symlink: false };
        const original = await makeZipEntry(name, encoder.encode("OLD\n"), attributes, limits, signal, level);
        // Legacy comments have no UTF-8 flag. Unicode filenames need a path extra.
        original.flags = 0;
        const entry = setZipEntryComment(original, comment, limits);
        const neighbor = setZipEntryComment(await makeZipEntry("neighbor.txt", encoder.encode("UNTOUCHED\n"), attributes, limits, signal, level), comments.CP437, limits);
        await writeFuseFile(fs, "/archive.zip", await writeZipArchive({ entries: [entry, neighbor], comment: new Uint8Array() }, limits, signal));
        await writeFuseFile(fs, `/${name}`, encoder.encode("UPDATED\n"));
        let stdout = "", stderr = "";
        const result = await createZipCommand().execute({ command: "zip", args: ["-q", "-0", ...action, ...metadata, "archive.zip", name], cwd: "/", env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, fs, signal,
          stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stdout + stderr);
        assert.equal(stdout, "");
        assert.equal(stderr, "");
        const archive = await readZipArchive(await readFuseFile(fs, "/archive.zip"), limits, signal);
        assert.deepEqual(archive.entries.map(entry => entry.name), [name, "neighbor.txt"]);
        assert.deepEqual(archive.entries[0]!.comment, comment);
        assert.deepEqual(archive.entries[1]!.comment, comments.CP437);
        assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), encoder.encode("UPDATED\n"));
        assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[1]!, limits, signal), { signal }), encoder.encode("UNTOUCHED\n"));
      } finally { await fs.destroy(); }
    });
  }
}
