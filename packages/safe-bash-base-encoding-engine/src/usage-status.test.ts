import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBaseCommand } from "./base.js";

// GNU coreutils 9.4 output/status; the reported usage cases also match 9.11.
const cases: { args: string[]; input: string; stdout: string; exitCode: number }[] =
  JSON.parse(readFileSync(new URL("./basenc-usage-cases.json", import.meta.url), "utf8"));

for (const command of ["basenc", "base32", "base64"] as const) {
  const controls = command === "basenc" ? cases : ["-x", "-w", "-wno", "-w-1", "--decode=bad"].map(arg => ({
    args: [arg], input: "4142", stdout: "", exitCode: 1,
  }));
  for (const item of controls) test(`${command} usage status: ${item.args.join(" ")}`, async () => {
    let stdout = "", stderr = "";
    const result = await createBaseCommand(command, Infinity).execute({
      command, ...createCommandArguments(item.args), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout], [item.exitCode, item.stdout]);
    assert.equal(stderr.length > 0, item.exitCode !== 0);
  });
}

// Recorded GNU usage diagnostics; invalid data/wrap errors do not suggest help.
for (const [args, message] of [
  [[], "missing encoding type\nTry 'basenc --help' for more information."],
  [["--base64", "-x"], "invalid option -- 'x'\nTry 'basenc --help' for more information."],
  [["--base64", "-wno"], "invalid wrap size: 'no'"],
  [["--base"], "option '--base' is ambiguous; possibilities: '--base64' '--base64url' '--base32' '--base32hex' '--base16' '--base2msbf' '--base2lsbf' '--base58'\nTry 'basenc --help' for more information."],
  [["--base64", "--base6"], "option '--base6' is ambiguous; possibilities: '--base64' '--base64url'\nTry 'basenc --help' for more information."],
] as const) test(`basenc diagnostic: ${args.join(" ")}`, async () => {
  let stderr = "";
  const result = await createBaseCommand("basenc", Infinity).execute({
    command: "basenc", ...createCommandArguments(args), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(),
    stdin: { [Symbol.asyncIterator]() { assert.fail("usage error consumed stdin"); } },
    signal: new AbortController().signal,
    stdout: { async write() { assert.fail("usage error wrote stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual([result.exitCode, stderr], [1, `basenc: ${message}\n`]);
});
