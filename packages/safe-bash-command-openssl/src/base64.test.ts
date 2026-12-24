import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand} from "./index.js";
import cases from "./base64-cases.json" with {type: "json"};

async function run(args: string[], input: string, maxBufferedBytes = 4096, fs = createMemoryFuseFileSystem()) {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const result = await createOpensslCommand({maxBufferedBytes}).execute({
    args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { yield new TextEncoder().encode(input); })(),
    stdout: {async write(bytes: Uint8Array) {output.push(bytes.slice());}},
    stderr: {async write(bytes: Uint8Array) {errors.push(bytes.slice());}},
  } as unknown as CommandContext);
  return {exitCode: result.exitCode, outputHex: Buffer.concat(output).toString("hex"), stderr: Buffer.concat(errors).toString()};
}

// Byte-exact expectations recorded with OpenSSL 3.0.13, C locale.
for (const {input, noNewline, outputHex} of cases) {
  test(`base64 decoding ${JSON.stringify(input)}${noNewline ? " -A" : ""}`, async () => {
    assert.deepEqual(await run(["base64", "-d", ...(noNewline ? ["-A"] : [])], input), {
      exitCode: 0, outputHex, stderr: "",
    });
  });
}

test("enc base64 aliases use the same decoder and virtual file output", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const option of ["-a", "-base64"]) {
    assert.deepEqual(await run(["enc", option, "-d"], "Y!WJj\n"), {exitCode: 0, outputHex: "", stderr: ""});
    await writeFuseFile(fs, "/input", new TextEncoder().encode("YWJj"));
    assert.deepEqual(await run(["enc", option, "-d", "-A", "-in", "/input", "-out", "/output"], "", 4096, fs), {
      exitCode: 0, outputHex: "", stderr: "",
    });
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "abc");
  }
});

test("malformed base64 still obeys input limits before replacing virtual output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  const result = await run(["base64", "-d", "-out", "/output"], "Y!WJj\n", 4, fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /input exceeds maximum buffered size/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "keep");
});

test("encrypted base64 input retains default and -A decoding semantics", async () => {
  const args = ["enc", "-aes-256-ctr", "-d", "-a", "-K", "0".repeat(64), "-iv", "0".repeat(32)];
  for (const [input, flags, outputHex] of [
    ["v!fej\n", [], ""], ["vfej\n", [], "616263"],
    ["vfej", [], ""], ["vfej", ["-A"], "616263"],
  ] as const) {
    assert.deepEqual(await run([...args, ...flags], input), {exitCode: 0, outputHex, stderr: ""});
  }
});
