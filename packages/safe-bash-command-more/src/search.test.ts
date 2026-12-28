import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMoreCommand } from "./index.js";

// Recorded util-linux more/glibc BRE syntax. Invalid searches retain this
// package's noninteractive contract: status 1, a diagnostic, and no stdin output.
for (const locale of ["C", "C.UTF-8"]) {
  for (const chunkSize of [1, 7, 65536]) {
    for (const [pattern, stdout] of [
      ["a**", null], ["a***", null], [String.raw`a\+*`, null], [String.raw`a\{1,2\}*`, null],
      ["[", null], ["a*", "skip\nabc\na*\ntail\n"], [String.raw`a\*`, "a*\ntail\n"],
    ] as const) {
      test(`more BRE ${pattern} in ${locale}, chunks ${chunkSize}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.from("skip\nabc\na*\ntail\n");
        let output = "", errors = "";
        const result = await createMoreCommand().execute({
          command: "more", args: [`+/${pattern}`], cwd: "/", env: { LC_ALL: locale }, fs,
          signal: new AbortController().signal,
          stdin: (async function* () {
            for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
          })(),
          stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, stdout === null ? 1 : 0, errors);
        assert.equal(output, stdout ?? "");
        if (stdout === null) assert.match(errors, /^more: .+\n$/);
        else assert.equal(errors, "");
      });
    }
  }
}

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
