import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { toByteSource } from "safe-bash-contracts";
import { createSortCommand } from "./index.js";

for (const index of ["9007199254740992", "18446744073709551616", "9".repeat(400)]) {
  for (const [args, stdin, stdout] of [
    [["-k", index], "2\n1\n", "1\n2\n"],
    [["-s", "-k", index], "2\n1\n", "2\n1\n"],
    [["-u", "-k", index], "2\n1\n", "2\n"],
    [["-s", "-k", `1.${index}`], "2\n1\n", "2\n1\n"],
    [["-s", "-k", `2.${index}`], "a 2\nb 1\n", "a 2\nb 1\n"],
    [["-s", "-k", `2,${index}`], "a 2\nb 1\n", "b 1\na 2\n"],
    [["-s", "-k", `2,2.${index}`], "a 2\nb 1\n", "b 1\na 2\n"],
  ] as const) test(`oversized key ${args.join(" ")}`, async () => {
    const output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = await createSortCommand().execute({
      command: "sort", args, fs: createMemoryFuseFileSystem(), cwd: "/",
      env: { LC_ALL: "C", TZ: "UTC0" }, signal: new AbortController().signal,
      stdin: toByteSource(stdin),
      stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
      stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
      onInternalError(error) { throw error; },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(errors).toString(), "");
    assert.equal(Buffer.concat(output).toString(), stdout);
  });
}
