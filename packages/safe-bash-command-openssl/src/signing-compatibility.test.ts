import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, sign, verify} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand} from "./index.js";

for (const fixture of ["rsa-large-exponent", "rsa-multiprime", "ec-attributes"]) {
  test(`portable command retains ${fixture} signing and verification`, async () => {
    const fs = createMemoryFileSystem();
    const key = readFileSync(new URL(`../tests/${fixture}.pem`, import.meta.url));
    const privateKey = createPrivateKey(key);
    const publicKey = createPublicKey(privateKey);
    const message = new Uint8Array([0, 255, 3]);
    await fs.writeFile("/key", key);
    await fs.writeFile("/public", Buffer.from(publicKey.export({type: "spki", format: "pem"})));
    await fs.writeFile("/native-signature", sign("sha256", message, privateKey));
    const run = async (args: string[]) => {
      let error = "";
      const result = await createOpensslCommand().execute({
        args: ["dgst", "-sha256", ...args], cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () { yield message; })(),
        stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) { error += new TextDecoder().decode(bytes); }},
      } as unknown as CommandContext);
      assert.equal(result.exitCode, 0, error);
    };
    await run(["-sign", "/key", "-out", "/signature"]);
    assert.equal(verify("sha256", message, publicKey, await fs.readFile("/signature")), true);
    await run(["-verify", "/public", "-signature", "/native-signature"]);
    await run(["-prverify", "/key", "-signature", "/native-signature"]);
  });
}

for (const stage of ["read", "sign", "verify"] as const) {
  for (const abort of [false, true]) {
    test(`fallback ${stage} stops after ${abort ? "cancellation" : "cleanup"}`, async t => {
      const fs = createMemoryFileSystem();
      const pem = readFileSync(new URL("../tests/rsa-large-exponent.pem", import.meta.url));
      const privateKey = createPrivateKey(pem);
      await fs.writeFile("/key", stage === "verify" ? Buffer.from(createPublicKey(privateKey).export({type: "spki", format: "pem"})) : pem);
      await fs.writeFile("/message", new Uint8Array([1]));
      await fs.writeFile("/signature", new Uint8Array([2]));
      let entered!: () => void, release!: () => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      const held = new Promise<void>(resolve => { release = resolve; });
      if (stage === "read") {
        const read = fs.readFile.bind(fs);
        t.mock.method(fs, "readFile", async (path: string) => {
          if (path === "/message") { entered(); await held; }
          return read(path);
        });
      } else if (stage === "sign") {
        t.mock.method(crypto.subtle, "sign", async () => { entered(); await held; return new ArrayBuffer(128); });
      } else {
        t.mock.method(crypto.subtle, "verify", async () => { entered(); await held; return false; });
      }
      const controller = new AbortController(), reason = new Error("cancelled fallback");
      let cleanup!: () => void;
      let stderr = "", written = 0;
      const result = createOpensslCommand().execute({
        args: ["pkeyutl", ...(stage === "verify" ? ["-verify", "-pubin", "-sigfile", "/signature"] : ["-sign"]), "-inkey", "/key", "-in", "/message"],
        cwd: "/", env: {}, fs, signal: controller.signal,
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
