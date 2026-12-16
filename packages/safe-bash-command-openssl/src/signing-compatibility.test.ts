import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand} from "./index.js";

for (const fixture of ["rsa-large-exponent", "rsa-multiprime", "ec-attributes", "prime256v1", "secp384r1", "secp521r1"]) {
  test(`portable command retains ${fixture} signing and verification`, async t => {
    const fs = createMemoryFuseFileSystem();
    const explicit = !fixture.startsWith("rsa-") && fixture !== "ec-attributes";
    const key = explicit
      ? generateKeyPairSync("ec", {namedCurve: fixture, paramEncoding: "explicit"}).privateKey.export({type: "pkcs8", format: "pem"})
      : readFileSync(new URL(`../tests/${fixture}.pem`, import.meta.url));
    const privateKey = createPrivateKey(key);
    const publicKey = createPublicKey(privateKey);
    const message = new Uint8Array([0, 255, 3]);
    await writeFuseFile(fs, "/key", Buffer.from(key));
    await writeFuseFile(fs, "/public", Buffer.from(publicKey.export({type: "spki", format: "pem"})));
    await writeFuseFile(fs, "/native-signature", sign("sha256", message, privateKey));
    if (explicit) {
      t.mock.method(crypto.subtle, "sign", () => { throw new Error("EC signing must remain in Rust"); });
      t.mock.method(crypto.subtle, "verify", () => { throw new Error("EC verification must remain in Rust"); });
    }
    const run = async (args: string[]) => {
      let error = "";
      const result = await createOpensslCommand().execute({
        args: ["dgst", "-sha256", ...args], cwd: "/", env: {}, fs: fs,
        signal: new AbortController().signal,
        stdin: (async function* () { yield message; })(),
        stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) { error += new TextDecoder().decode(bytes); }},
      } as unknown as CommandContext);
      assert.equal(result.exitCode, 0, error);
    };
    await run(["-sign", "/key", "-out", "/signature"]);
    assert.equal(verify("sha256", message, publicKey, await readFuseFile(fs, "/signature")), true);
    await run(["-verify", "/public", "-signature", "/native-signature"]);
    await run(["-prverify", "/key", "-signature", "/native-signature"]);
    if (explicit) {
      await writeFuseFile(fs, "/key", Buffer.from(privateKey.export({type: "sec1", format: "pem"})));
      await run(["-sign", "/key", "-out", "/signature"]);
      assert.equal(verify("sha256", message, publicKey, await readFuseFile(fs, "/signature")), true);
    }
  });
}

for (const stage of ["read", "sign", "verify", "jwk-export", "jwk-import", "der-export"] as const) {
  for (const abort of [false, true]) {
    test(`fallback ${stage} stops after ${abort ? "cancellation" : "cleanup"}`, async t => {
      const fs = createMemoryFuseFileSystem();
      const pem = stage.includes("-")
        ? generateKeyPairSync("ec", {namedCurve: "prime256v1", paramEncoding: "explicit"}).privateKey.export({type: "pkcs8", format: "pem"})
        : readFileSync(new URL("../tests/rsa-large-exponent.pem", import.meta.url));
      const privateKey = createPrivateKey(pem);
      await writeFuseFile(fs, "/key", stage === "verify" ? Buffer.from(createPublicKey(privateKey).export({type: "spki", format: "pem"})) : Buffer.from(pem));
      await writeFuseFile(fs, "/message", new Uint8Array([1]));
      await writeFuseFile(fs, "/signature", new Uint8Array([2]));
      let entered!: () => void, release!: () => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      const held = new Promise<void>(resolve => { release = resolve; });
      if (stage === "read") {
        const entry = await fs.lookup(fs.root, new TextEncoder().encode("message"));
        t.after(() => fs.forget(entry.ino, 1));
        const read = fs.read;
        t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
          if (args[0] === entry.ino) { entered(); await held; }
          return read(...args);
        });
      } else if (stage === "sign") {
        t.mock.method(crypto.subtle, "sign", async () => { entered(); await held; return new ArrayBuffer(128); });
      } else if (stage === "verify") {
        t.mock.method(crypto.subtle, "verify", async () => { entered(); await held; return false; });
      } else {
        const method = stage === "jwk-import" ? "importKey" : "exportKey";
        const original = crypto.subtle[method];
        t.mock.method(crypto.subtle, method, async (...args: unknown[]) => {
          if (args[0] === (stage === "der-export" ? "pkcs8" : "jwk")) { entered(); await held; }
          return Reflect.apply(original, crypto.subtle, args);
        });
      }
      const controller = new AbortController(), reason = new Error("cancelled fallback");
      let cleanup!: () => void;
      let stderr = "", written = 0;
      const result = createOpensslCommand().execute({
        args: ["pkeyutl", "-rawin", ...(stage === "verify" ? ["-verify", "-pubin", "-sigfile", "/signature"] : ["-sign"]), "-inkey", "/key", "-in", "/message"],
        cwd: "/", env: {}, fs: fs, signal: controller.signal,
        registerCleanup(callback: () => void) { cleanup = callback; },
        stdin: (async function* () {})(),
        stdout: {async write(bytes: Uint8Array) { written += bytes.length; }},
        stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }},
      } as unknown as CommandContext);
      const outcome = abort ? assert.rejects(async () => result, error => error === reason) : result;
      await started;
      if (abort) controller.abort(reason);
      cleanup();
      release();
      const completed = await outcome;
      assert.equal(written, 0);
      if (abort) assert.equal(stderr, "");
      else { assert.equal(completed?.exitCode, 1); assert.match(stderr, /closed/); }
    });
  }
}
