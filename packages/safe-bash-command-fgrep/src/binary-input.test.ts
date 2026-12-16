import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFgrepCommand } from "./index.js";

// Recorded GNU grep 3.11, LC_ALL=C.UTF-8, with the fgrep diagnostic name.
for (const [name, args, hex, stdout, stderr, exitCode] of [
  ["NUL input", [], "613100620a", "", "fgrep: (standard input): binary file matches\n", 0],
  ["invalid UTF-8", [], "ff61310a", "", "fgrep: (standard input): binary file matches\n", 0],
  ["explicit text", ["-a"], "ff613100620a", "ff613100620a", "", 0],
  ["ignore binary", ["-I"], "613100620a", "", "", 1],
  ["binary nonmatch", [], "007a0a", "", "", 1],
  ["Unicode text", [], "c3a961310a", "c3a961310a", "", 0],
  ["ignore binary beyond a matcher batch", ["-I"], "61310a".repeat(129) + "00620a", "", "", 1],
] as const) test(`fgrep ${name}`, async () => {
  const out: Uint8Array[] = [], err: Uint8Array[] = [];
  const result = await createFgrepCommand().execute({
    command: "fgrep", args: [...args, "a1"], cwd: "/", env: { LC_ALL: "C.UTF-8" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(Buffer.from(hex, "hex")),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { out.push(bytes.slice()); } },
    stderr: { async write(bytes) { err.push(bytes.slice()); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(out).toString("hex"), stderr: Buffer.concat(err).toString() },
    { exitCode, stdout, stderr });
});
