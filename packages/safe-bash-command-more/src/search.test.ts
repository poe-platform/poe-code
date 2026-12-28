import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMoreCommand } from "./index.js";

for (const [input, stdout, stderr, exitCode] of [
  ["aaab\na+b\ntail\n", "a+b\ntail\n", "", 0],
  ["aaab\ntail\n", "aaab\ntail\n", "more: Pattern not found\n", 1],
] satisfies [string, string, string, number][]) {
  test(`more entry point uses basic search expressions: status ${exitCode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let output = "", errors = "";
    const result = await createMoreCommand().execute({
      command: "more", args: ["+/^a+b$"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout: output, stderr: errors, exitCode: result.exitCode }, { stdout, stderr, exitCode });
  });
}

for (const locale of ["C.UTF-8", "C"]) {
  test(`more entry point uses ${locale} search classes and preserves bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.concat([Buffer.from("skip\né\n"), Buffer.from([0xff, 0, 10])]);
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const result = await createMoreCommand().execute({
      command: "more", args: ["+/^[[:alpha:]]$"], cwd: "/", env: { LC_ALL: locale }, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const found = locale === "C.UTF-8";
    assert.equal(result.exitCode, found ? 0 : 1);
    assert.equal(stderr, found ? "" : "more: Pattern not found\n");
    assert.deepEqual(Buffer.concat(stdout), found ? input.subarray(5) : input);
  });
}
