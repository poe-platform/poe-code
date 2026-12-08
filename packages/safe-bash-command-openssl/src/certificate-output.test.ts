import assert from "node:assert/strict";
import test from "node:test";
import {generateKeyPairSync} from "node:crypto";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand} from "./index.js";

for (const args of [["-outform", "INVALID"], ["-checkend", "-1"],
  ["-addext", "basicConstraints=CA:TRUE,typo:1"]]) {
  test(`certificate ${args.join(" ")} preserves existing key and certificate outputs`, async () => {
    const fs = createMemoryFileSystem();
    const key = new TextEncoder().encode("existing private key");
    const certificate = new TextEncoder().encode("existing certificate");
    await fs.writeFile("/key", key);
    await fs.writeFile("/certificate", certificate);
    let stderr = "";
    const result = await createOpensslCommand().execute({
      args: ["req", "-new", "-x509", "-newkey", "ed25519", "-subj", "/CN=test", "-keyout", "/key", "-out", "/certificate", ...args],
      cwd: "/", env: {}, fs: fs.fuse, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: {async write() { assert.fail("no output on invalid options"); }},
      stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }},
    } as unknown as CommandContext);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /format must be PEM or DER|invalid checkend interval|invalid basic constraints/);
    assert.deepEqual(await fs.readFile("/key"), key);
    assert.deepEqual(await fs.readFile("/certificate"), certificate);
  });
}

for (const stage of ["read", "importKey", "spki", "sign", "pkcs8"]) {
  for (const abort of [false, true]) {
    test(`certificate ${stage} stops after ${abort ? "cancellation" : "cleanup"}`, async t => {
      const fs = createMemoryFileSystem();
      const key = generateKeyPairSync("ed25519").privateKey.export({type: "pkcs8", format: "pem"});
      await fs.writeFile("/key", new TextEncoder().encode(key));
      const controller = new AbortController(), reason = new Error("cancelled certificate");
      let enter!: () => void, release!: () => void;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      const pending = new Promise<void>(resolve => { release = resolve; });
      let closed = false, held = false, callsAfterClose = 0, writes = 0, stderr = "";
      let cleanup!: () => void;
      for (const method of ["importKey", "exportKey", "sign"] as const) {
        const original = crypto.subtle[method];
        t.mock.method(crypto.subtle, method, async (...args: unknown[]) => {
          if (closed) callsAfterClose++;
          if (!held && (stage === method || method === "exportKey" && stage === args[0])) {
            held = true; enter(); await pending;
          }
          return Reflect.apply(original, crypto.subtle, args);
        });
      }
      if (stage === "read") {
        const original = fs.fuse!.read;
        t.mock.method(fs.fuse!, "read", async (...args: Parameters<typeof original>) => {
          enter(); await pending; return original(...args);
        });
      }
      const write = fs.fuse!.write!;
      fs.fuse!.write = async (...args: Parameters<typeof write>) => { writes++; return write(...args); };
      const result = createOpensslCommand().execute({
        args: ["req", "-new", "-x509", "-key", "/key", "-subj", "/CN=test", "-keyout", "/output-key", "-out", "/certificate"],
        cwd: "/", env: {}, fs: fs.fuse, signal: controller.signal,
        registerCleanup(callback: () => void) { cleanup = callback; },
        stdin: (async function* () {})(),
        stdout: {async write() { writes++; }},
        stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }},
      } as unknown as CommandContext);
      const outcome = abort ? assert.rejects(async () => result, error => error === reason) : result;
      await entered;
      if (abort) controller.abort(reason);
      closed = true; cleanup(); release();
      const completed = await outcome;
      assert.equal(writes, 0);
      assert.equal(callsAfterClose, 0);
      if (abort) assert.equal(stderr, "");
      else { assert.equal(completed?.exitCode, 1); assert.match(stderr, /closed/); }
    });
  }
}

for (const [maxBufferedBytes, args] of [[256, []], [128, ["-outform", "DER"]], [512, ["-text", "-outform", "DER"]]] as const) {
  test(`certificate output limit ${maxBufferedBytes} ${args.join(" ")} preserves existing outputs`, async () => {
    const fs = createMemoryFileSystem();
    const key = new TextEncoder().encode("existing private key");
    const certificate = new TextEncoder().encode("existing certificate");
    await fs.writeFile("/key", key);
    await fs.writeFile("/certificate", certificate);
    let stderr = "";
    const result = await createOpensslCommand({maxBufferedBytes}).execute({
      args: ["req", "-new", "-x509", "-newkey", "ed25519", "-subj", "/CN=test", "-keyout", "/key", "-out", "/certificate", ...args],
      cwd: "/", env: {}, fs: fs.fuse, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: {async write() { assert.fail("no output before size admission"); }},
      stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }},
    } as unknown as CommandContext);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /output exceeds maximum buffered size/);
    assert.deepEqual(await fs.readFile("/key"), key);
    assert.deepEqual(await fs.readFile("/certificate"), certificate);
  });
}
