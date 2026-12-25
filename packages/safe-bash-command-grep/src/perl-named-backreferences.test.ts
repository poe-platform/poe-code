import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";

const references = [String.raw`\k<x>`, String.raw`\k'x'`, String.raw`\k{x}`, String.raw`\g{x}`, "(?P=x)"];

// Recorded GNU grep 3.11 -oP, C.UTF-8 stdout/status. Diagnostics use our own wording.
for (const [pattern, input, expected, exitCode] of [
  ...references.map(reference => [`(?<x>a+)b${reference}`, "aba\n", "aba\n", 0] as const),
  ...references.map(reference => [reference, "aba\n", "", 2] as const),
  [String.raw`(a+)b\1`, "aba\n", "aba\n", 0],
  [String.raw`(?<x>a+)b\1`, "aba\n", "aba\n", 0],
  [String.raw`(?<x>ab|a)b\k<x>`, "aba abbab\n", "aba\nabbab\n", 0],
  [String.raw`(?:(?<x>a)|b)\k<x>`, "bb\n", "", 1],
] as const) test(`grep -oP named backreference: ${pattern} on ${input.trim()}`, async () => {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createGrepCommand().execute({
    command: "grep", args: ["-oP", pattern], cwd: "/", env: { LC_ALL: "C.UTF-8" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, exitCode);
  assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected));
  if (exitCode === 2) assert.match(Buffer.concat(stderr).toString(), /invalid PCRE group reference/);
  else assert.equal(Buffer.concat(stderr).length, 0);
});
