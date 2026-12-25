import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import test from "node:test";
import { createStandardCommands } from "../../src/commands/index.js";
import { createSshCommands } from "../../src/commands/ssh/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("SSH verification in loop substitutions retains signer and namespace checks", async () => {
  const fs = createMemoryFuseFileSystem(), registry = new CommandRegistry();
  for (const command of [...createStandardCommands(), ...createSshCommands()]) registry.register(command);
  const shell = new Shell({ fs: fs, commands: registry });
  const text = new TextEncoder();
  try {
    assert.equal((await shell.exec("ssh-keygen -q -t ed25519 -N '' -f /key")).exitCode, 0);
    await writeFuseFile(fs, "/message", text.encode("signed message"));
    assert.equal((await shell.exec("ssh-keygen -Y sign -n git -f /key /message")).exitCode, 0);
    const publicKey = new TextDecoder().decode(await readFuseFile(fs, "/key.pub")).trim();
    const signed = await shell.exec(`for i in 1 2 3; do out=$(cat /message | ssh-keygen -Y sign -n git -f /key); done; printf '%s' "$out"`);
    assert.equal(signed.exitCode, 0, signed.stderr);
    const signature = Buffer.from(signed.stdout.split("\n").slice(1, -1).join(""), "base64").subarray(-64);
    const publicBytes = Buffer.from(publicKey.split(" ")[1]!, "base64").subarray(-32);
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicBytes.toString("base64url") }, format: "jwk" });
    const payload = Buffer.concat([
      Buffer.from("SSHSIG"),
      Buffer.from("00000003676974000000000000000673686135313200000040", "hex"),
      createHash("sha512").update("signed message").digest(),
    ]);
    assert.equal(verify(null, payload, key, signature), true);
    for (const [allowed, namespace, accepted] of [
      ["", "git", false],
      [`bob ${publicKey}`, "git", false],
      [`# alice ${publicKey}`, "git", false],
      [`alice ${publicKey}`, "wrong", false],
      [`alice ${publicKey}`, "git", true],
    ] as const) {
      await writeFuseFile(fs, "/allowed", text.encode(allowed));
      const result = await shell.exec(`for i in 1 2 3; do out=$(cat /message | ssh-keygen -Y verify -f /allowed -I alice -n ${namespace} -s /message.sig); status=$?; done; printf '%s\\n%s' "$status" "$out"`);
      assert.equal(result.exitCode, 0, result.stderr);
      if (accepted) assert.match(result.stdout, /^0\nGood "git" signature for alice /);
      else assert.equal(result.stdout, "1\nCould not verify signature.", `allowed=${allowed}, namespace=${namespace}`);
    }
    const wrongNamespace = await shell.exec(`for i in 1 2 3; do out=$(cat /message | ssh-keygen -Y check-novalidate -n wrong -s /message.sig); status=$?; done; printf '%s\\n%s' "$status" "$out"`);
    assert.equal(wrongNamespace.stdout, "1\n");
    await writeFuseFile(fs, "/allowed", text.encode(`# alice ${publicKey}`));
    const commented = await shell.exec(`for i in 1 2 3; do out=$(ssh-keygen -Y find-principals -f /allowed -s /message.sig); status=$?; done; printf '%s\\n%s' "$status" "$out"`);
    assert.equal(commented.stdout, "1\n");
  } finally { await shell.dispose(); }
});
