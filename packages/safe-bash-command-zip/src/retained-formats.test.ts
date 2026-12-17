import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, writeZipArchive } from "safe-bash-zip-engine/zip-format";
import { createZipCommand } from "./index.js";

// APPNOTE: callers copying compressed members need not implement their codec.
for (const action of ["update", "copy", "delete neighbor", "delete opaque"] as const) test(`zip ${action} retains opaque members without decoding`, async () => {
  const fs = createMemoryFuseFileSystem();
  const signal = new AbortController().signal, limits = settings({});
  const entries = await Promise.all(["opaque", "plain"].map(name => makeZipEntry(name, new TextEncoder().encode(name), {
    modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, 0)));
  const original = await writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal);
  const view = new DataView(original.buffer, original.byteOffset, original.byteLength);
  const central = view.getUint32(original.length - 6, true);
  view.setUint16(4, 63, true);
  view.setUint16(8, 98, true);
  view.setUint16(central + 6, 63, true);
  view.setUint16(central + 10, 98, true);
  view.setUint16(central + 36, 2, true);
  await writeFuseFile(fs, "/archive.zip", original);
  await writeFuseFile(fs, "/plain", new TextEncoder().encode("updated"));
  let stdout = "", stderr = "";
  const args = action === "copy" ? ["-U", "archive.zip", "--out", "copy.zip"]
    : action === "update" ? ["archive.zip", "plain"]
    : ["-d", "archive.zip", action === "delete opaque" ? "opaque" : "plain"];
  try {
    const result = await createZipCommand().execute({ command: "zip", args, cwd: "/", env: {}, fs, signal,
      stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stdout + stderr);
    assert.equal(stderr, "");
    const output = await readFuseFile(fs, action === "copy" ? "/copy.zip" : "/archive.zip");
    const archive = await readZipArchive(output, limits, signal, { retain: true });
    assert.deepEqual(archive.entries.map(entry => entry.name), action === "delete opaque" ? ["plain"] : action === "delete neighbor" ? ["opaque"] : ["opaque", "plain"]);
    if (action !== "delete opaque") {
      const retained = archive.entries[0]!;
      assert.equal(retained.method, 98);
      assert.equal(retained.versionNeeded, 63);
      assert.equal(retained.internalAttributes, 2);
      assert.deepEqual(retained.data, entries[0]!.data);
    }
    const plain = archive.entries.find(entry => entry.name === "plain");
    if (plain) assert.equal(new TextDecoder().decode(await collectBytes(decodeZipEntry(plain, limits, signal), { signal })), action === "update" ? "updated" : "plain");
    if (action === "copy") assert.deepEqual(await readFuseFile(fs, "/archive.zip"), original);
    else await assert.rejects(statFusePath(fs, "/copy.zip"), { code: "ENOENT" });
    assert.ok(stdout.includes(action.startsWith("delete") ? "deleting:" : action === "copy" ? "copying:" : "updating:"), stdout);
  } finally { await fs.destroy(); }
});
