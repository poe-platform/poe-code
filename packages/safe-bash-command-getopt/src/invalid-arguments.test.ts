import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

for (const [operand, diagnostic] of [
  ["x\u0000y", "NUL is not supported in arguments"],
  ["\ud800", "arguments must contain well-formed Unicode"],
  ["\ud800x", "arguments must contain well-formed Unicode"],
  ["\udc00", "arguments must contain well-formed Unicode"],
  ["\udc00\ud800", "arguments must contain well-formed Unicode"],
  ["𝄞", undefined],
  ["", undefined],
] as const) {
  test(`argument admission for ${JSON.stringify(operand)}`, async () => {
    const args = ["-o", "", "--", operand];
    let stdout = "", stderr = "";
    const result = await createGetoptCommand().execute({
      command: "getopt", args, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: diagnostic === undefined ? 0 : 2,
      stdout: diagnostic === undefined ? ` -- '${operand}'\n` : "",
      stderr: diagnostic === undefined ? "" : `getopt: ${diagnostic}\n`,
    });
    assert.equal(evalSyncGetopt(args, {}), diagnostic === undefined ? ` -- '${operand}'` : undefined);
  });
}

for (const invalid of ["\u0000", "\ud800", "\udc00"]) {
  test(`synchronous validation includes discarded arguments: ${JSON.stringify(invalid)}`, () => {
    assert.equal(evalSyncGetopt(["-o", "", "-n", invalid, "--"], {}), undefined);
    assert.equal(evalSyncGetopt(["-Q", "-o", "", "--", invalid], {}), undefined);
    assert.equal(evalSyncGetopt(["", invalid], { GETOPT_COMPATIBLE: "1" }), undefined);
  });
}
