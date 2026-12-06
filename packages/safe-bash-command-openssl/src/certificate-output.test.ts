import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand} from "./index.js";

for (const args of [["-outform", "INVALID"], ["-checkend", "-1"]]) {
  test(`certificate ${args.join(" ")} preserves existing key and certificate outputs`, async () => {
    const fs = createMemoryFileSystem();
    const key = new TextEncoder().encode("existing private key");
    const certificate = new TextEncoder().encode("existing certificate");
    await fs.writeFile("/key", key);
    await fs.writeFile("/certificate", certificate);
    let stderr = "";
    const result = await createOpensslCommand().execute({
      args: ["req", "-new", "-x509", "-newkey", "ed25519", "-subj", "/CN=test", "-keyout", "/key", "-out", "/certificate", ...args],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: {async write() { assert.fail("no output on invalid options"); }},
      stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }},
    } as unknown as CommandContext);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /format must be PEM or DER|invalid checkend interval/);
    assert.deepEqual(await fs.readFile("/key"), key);
    assert.deepEqual(await fs.readFile("/certificate"), certificate);
  });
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
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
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
