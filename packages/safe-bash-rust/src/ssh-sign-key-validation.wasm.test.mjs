import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("native SSH signing rejects mismatched key material without replacing signatures", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {"/message": "message", "/message.sig": "keep signature"}});
  try {
    assert.equal((await shell.exec("ssh-keygen -q -t ed25519 -N '' -f /key")).exitCode, 0);
    const raw = Buffer.from(Buffer.from(await readFuseFile(shell.fs, "/key")).toString().split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
    let offset = 15;
    for (let i = 0; i < 3; i++) offset += 4 + raw.readUInt32BE(offset);
    offset += 4; // number of keys
    offset += 4 + raw.readUInt32BE(offset); // public key blob
    offset += 4 + 8; // private blob length and check integers
    offset += 4 + raw.readUInt32BE(offset); // key type
    raw[offset + 4] ^= 1;
    await writeFuseFile(shell.fs, "/key", Buffer.from(`-----BEGIN OPENSSH PRIVATE KEY-----\n${raw.toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`));
    for (const input of ["/message", "< /message"]) {
      const result = await shell.exec(`ssh-keygen -Y sign -f /key -n file ${input}`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /invalid OpenSSH Ed25519 key/);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/message.sig")).toString(), "keep signature");
    }
  } finally { await shell.dispose(); }
});
