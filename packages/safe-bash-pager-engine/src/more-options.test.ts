import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

// util-linux 2.40.2 more.c argscan: -n/--lines uses strtou16_or_err.
// The sandbox reports malformed options before reading any input.
for (const args of [
  ["--unknown"], ["-Z"], ["+invalid"], ["+"],
  ["-n", "-1"], ["-n65536"], ["-n", "9999999999999999999999999"],
  ["--lines=65536"], ["--lines", "-1"], ["--lines="], ["-n"],
]) {
  test(`more rejects ${args.join(" ")} before reading stdin`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createPagerCommand("more").execute({
      command: "more", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { assert.fail("invalid options must not read stdin"); yield new Uint8Array(); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.ok(stderr.startsWith("more: "), stderr);
  });
}

for (const args of [["-h"], ["--help"], ["-sh"]]) {
  test(`more ${args.join(" ")} prints help`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createPagerCommand("more").execute({
      command: "more", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { assert.fail("help must not read stdin"); yield new Uint8Array(); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.ok(stdout.startsWith("Usage: more "), stdout);
    assert.equal(stderr, "");
  });
}

for (const args of [["-s"], ["--squeeze"], ["-sn0"], ["-sn+20"], ["-s", "--lines=+20"], ["-sn65535"], ["-s", "--lines=65535"], ["-s", "-n", "20"]]) {
  test(`more ${args.join(" ")} preserves noninteractive output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createPagerCommand("more").execute({
      command: "more", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource("first\n\n\nlast\n"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "first\n\nlast\n", stderr: "" });
  });
}
