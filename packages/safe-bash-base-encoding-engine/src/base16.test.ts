import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type ByteSource, toByteSource } from "safe-bash-contracts";
import { createBaseCommand } from "./base.js";

for (const [input, ignore, expected] of [
  ["ff", false, [255]],
  ["aAbBcCdDeEfF", false, [170, 187, 204, 221, 238, 255]],
  ["a!b:c?d", true, [171, 205]],
  ["0a\nFf\r12", true, [10, 255, 18]],
] as const) {
  for (const split of [false, true]) test(`base16 decodes ${JSON.stringify(input)} across ${split ? "single-byte" : "whole-input"} chunks`, async () => {
    const bytes: number[] = [];
    let stderr = "";
    const stdin: ByteSource = split ? (async function* () {
      for (const byte of new TextEncoder().encode(input)) yield Uint8Array.of(byte);
    })() : toByteSource(input);
    const result = await createBaseCommand("basenc", Infinity).execute({
      command: "basenc", args: ["--base16", ignore ? "-di" : "-d"],
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin,
      signal: new AbortController().signal,
      stdout: { async write(chunk) { bytes.push(...chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(bytes, expected);
    assert.equal(stderr, "");
  });
}
