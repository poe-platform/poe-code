import assert from "node:assert/strict";
import {createHash, createHmac} from "node:crypto";
import test from "node:test";
import {createMemoryFuseFileSystem, toByteSource} from "@poe-code/safe-fs/core";
import {createSafeJsNodeCommand} from "./commands/node/safejs.js";
import {createDefaultSafeJsRuntime} from "./safejs-runtime.js";

test("SafeJS crypto preserves digest and HMAC bytes, aliases and encodings across WASM boundaries", async () => {
  const names = ["md5", "sha1", "SHA-256", "sha384", "sha512"];
  const lengths = [0, 63, 64, 65, 127, 128, 129, 65537];
  const expected: string[] = [];
  for (const name of names) {
    for (const length of lengths) {
      for (const encoding of ["hex", "base64", "base64url"] as const) {
        const input = Buffer.concat([Buffer.from([0, 255, 128, 65]), Buffer.from("café 😀"), Buffer.from("x".repeat(length))]);
        expected.push(createHash(name).update(input).digest(encoding));
        expected.push(createHmac(name, "k".repeat(length)).update(input).digest(encoding));
      }
    }
  }
  let stdout = "", stderr = "";
  const command = createSafeJsNodeCommand({runtime: await createDefaultSafeJsRuntime()});
  const result = await command.execute({command: "node", args: ["-e", `
    const crypto = require("node:crypto");
    for (const name of ${JSON.stringify(names)}) {
      for (const length of ${JSON.stringify(lengths)}) {
        for (const encoding of ["hex", "base64", "base64url"]) {
          for (const hash of [crypto.createHash(name), crypto.createHmac(name, "k".repeat(length))]) {
            hash.update([0, 255, 128, 65]);
            hash.update("café 😀");
            hash.update("x".repeat(length));
            console.log(hash.digest(encoding));
          }
        }
      }
    }
  `], fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
    stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(stdout.trimEnd().split("\n"), expected);
});
