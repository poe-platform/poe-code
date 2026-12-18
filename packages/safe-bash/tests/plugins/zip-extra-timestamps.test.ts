import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { archiveCommands, createMemoryFuseFileSystem, Shell } from "../../src/index.js";

// STORE member with APPNOTE NTFS times (tag 1) and Unix UID/GID (0x7875).
const archive = Buffer.from("UEsDBAoAAAgAAKuxblfaxkIoCQAAAAkAAAAEADMAZmlsZQoAIAAAAAAAAQAYADBbGMdHF9oBAOQCEEgX2gEwWxjHRxfaAXV4CwABBEDiAQAER5QDAG1ldGFkYXRhClBLAQIeAwoAAAgAAKuxblfaxkIoCQAAAAkAAAAEADMAAAAAAAAAAACkgQAAAABmaWxlCgAgAAAAAAABABgAMFsYx0cX2gEA5AIQSBfaATBbGMdHF9oBdXgLAAEEQOIBAARHlAMAUEsFBgAAAAABAAEAZQAAAF4AAAAAAA==", "base64");

test("unzip restores NTFS timestamps through the archive plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(archiveCommands());
  try {
    await writeFuseFile(fs, "/archive.zip", archive);
    const result = await shell.exec("unzip -q /archive.zip -d /extracted");
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout: "", stderr: "" });
    const stat = await statFusePath(fs, "/extracted/file");
    assert.equal(stat.mtimeNs, 1700000001123000000n);
    assert.equal(stat.atimeNs, 1700000123456000000n);
    assert.equal(stat.uid, 0); assert.equal(stat.gid, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/extracted/file")), "metadata\n");
    assert.deepEqual(await readFuseFile(fs, "/archive.zip"), Uint8Array.from(archive));
  } finally { await shell.dispose(); }
});
