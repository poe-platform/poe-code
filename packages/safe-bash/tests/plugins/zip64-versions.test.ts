import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { archiveCommands, createMemoryFuseFileSystem, Shell } from "../../src/index.js";

// Small APPNOTE ZIP64 archives with AES-256 (password "secret") and LZMA
// members. Their end records advertise the respective 5.1 and 6.3 versions.
const archives = [
  { name: "AES", password: "-P secret ", bytes: "UEsDBDMAAQhjAAAAIVwAAAAA//////////8KACgAbWVtYmVyLnR4dAEAEAANAAAAAAAAACkAAAAAAAAAVVQFAAEAuVVpAZkHAAIAQUUDAAAHBwcHBwcHBwcHBwcHBwcH9n3LcStslvMfsTHs5U4n8ksGIvqLpSdga1BLAQIeAzMAAQhjAAAAIVwAAAAA//////////8KADAAAAAAAAAAAACkgf////9tZW1iZXIudHh0AQAYAA0AAAAAAAAAKQAAAAAAAAAAAAAAAAAAAFVUBQABALlVaQGZBwACAEFFAwAAUEsGBiwAAAAAAAAALQMzAAAAAAAAAAAAAQAAAAAAAAABAAAAAAAAAGgAAAAAAAAAeQAAAAAAAABQSwYHAAAAAOEAAAAAAAAAAQAAAFBLBQYAAAAAAQABAGgAAAB5AAAAAAA=" },
  { name: "LZMA", password: "", bytes: "UEsDBD8AAggOAAAAIVx+gob3//////////8KAB0AbWVtYmVyLnR4dAEAEAANAAAAAAAAACEAAAAAAAAAVVQFAAEAuVVpCQQFAF0AABAAAC0SRkSkTJqLSLDU1LwrpjuO3//39QAAUEsBAh4DPwACCA4AAAAhXH6Chvf//////////woAJQAAAAAAAQAAAKSB/////21lbWJlci50eHQBABgADQAAAAAAAAAhAAAAAAAAAAAAAAAAAAAAVVQFAAEAuVVpUEsGBiwAAAAAAAAALQM/AAAAAAAAAAAAAQAAAAAAAAABAAAAAAAAAF0AAAAAAAAAZgAAAAAAAABQSwYHAAAAAMMAAAAAAAAAAQAAAFBLBQYAAAAAAQABAF0AAABmAAAAAAA=" },
];

for (const row of archives) test(`unzip extracts ZIP64 ${row.name} through the archive plugin`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(archiveCommands());
  try {
    const bytes = Buffer.from(row.bytes, "base64");
    await writeFuseFile(fs, "/archive.zip", bytes);
    const streamed = await shell.exec(`unzip ${row.password}-p /archive.zip member.txt`);
    assert.equal(streamed.exitCode, 0, streamed.stderr);
    assert.equal(streamed.stderr, "");
    assert.equal(streamed.stdout, "ZIP64 member\n");
    const extracted = await shell.exec(`unzip ${row.password}-q /archive.zip -d /extracted`);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(extracted.stderr, "");
    assert.equal(extracted.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/extracted/member.txt")), "ZIP64 member\n");
    assert.equal(Buffer.compare(await readFuseFile(fs, "/archive.zip"), bytes), 0);
  } finally { await shell.dispose(); }
});
