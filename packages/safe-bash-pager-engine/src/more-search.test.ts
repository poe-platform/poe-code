import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

// util-linux 2.40.2 more.c search() uses regcomp(..., REG_NOSUB): basic
// expressions. The noninteractive pager retains file output on a failed search.
for (const [name, pattern, input, stdout, stderr = "", exitCode = 0] of [
  ["more", "^a+b$", "aaab\na+b\ntail\n", "a+b\ntail\n"],
  ["more", "^(ab)$", "ab\n(ab)\ntail\n", "(ab)\ntail\n"],
  ["more", String.raw`^\(ab\)\1$`, "ab\nabab\ntail\n", "abab\ntail\n"],
  ["more", "^ab*$", "skip\nabbb\ntail\n", "abbb\ntail\n"],
  ["more", "^a+b$", "aaab\ntail\n", "aaab\ntail\n", "more: Pattern not found\n", 1],
  ["less", "^a+b$", "skip\naaab\na+b\n", "aaab\na+b\n"],
  ["less", "^a**$", "skip\naaa\ntail\n", "aaa\ntail\n"],
  ["less", "^a***$", "skip\naaa\ntail\n", "aaa\ntail\n"],
  ["less", "^a+*$", "skip\naaa\ntail\n", "aaa\ntail\n"],
  ["less", "^a{1,2}*$", "skip\naaa\ntail\n", "aaa\ntail\n"],
] satisfies ["less" | "more", string, string, string, string?, number?][]) {
  test(`${name} startup search ${pattern} in ${JSON.stringify(input)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = new TextEncoder().encode(input);
    await writeFuseFile(fs, "/input", bytes);
    let output = "", errors = "";
    const result = await createPagerCommand(name).execute({
      command: name, args: [`+/${pattern}`, "/input"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { errors += new TextDecoder().decode(chunk); } },
    });
    assert.deepEqual({ stdout: output, stderr: errors, exitCode: result.exitCode }, {
      stdout: (name === "more" ? "::::::::::::::\n/input\n::::::::::::::\n" : "") + stdout, stderr, exitCode,
    });
    assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
  });
}

for (const locale of ["C", "C.UTF-8"]) {
  for (const pattern of ["a**", "a***", String.raw`a\+*`, String.raw`a\{1,2\}*`, "["]) {
    test(`more rejects invalid BRE ${pattern} in ${locale}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let output = "", errors = "";
      const result = await createPagerCommand("more").execute({
        command: "more", args: [`+/${pattern}`], cwd: "/", env: { LC_ALL: locale }, fs,
        signal: new AbortController().signal, stdin: toByteSource("skip\nabc\ntail\n"),
        stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(output, "");
      assert.match(errors, /^more: .+\n$/);
    });
  }
}
