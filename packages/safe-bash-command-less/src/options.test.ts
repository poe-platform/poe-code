import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLessCommand, evalSyncLess } from "./index.js";

for (const [args, expected] of [
  [["-o", "output.log"], { exitCode: 1, stdout: "", stderr: "less: unsupported option: -o\n" }],
  [["--pattern"], { exitCode: 1, stdout: "", stderr: "less: pattern required after --pattern\n" }],
  [["-N", "--line-numbers"], { exitCode: 0, stdout: "skip\nmatch\ntail\n", stderr: "" }],
  [["--LINE-NUMBERS"], { exitCode: 0, stdout: "     1  skip\n     2  match\n     3  tail\n", stderr: "" }],
  [["+G"], { exitCode: 0, stdout: "tail\n", stderr: "" }],
  [["++/match"], { exitCode: 0, stdout: "match\ntail\n", stderr: "" }],
  [["+/absent"], { exitCode: 1, stdout: "skip\nmatch\ntail\n", stderr: "less: Pattern not found\n" }],
  [["-FRX", "+2"], { exitCode: 0, stdout: "match\ntail\n", stderr: "" }],
] satisfies [string[], { exitCode: number; stdout: string; stderr: string }][]) {
  test(`less entry point validates options: ${args.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createLessCommand().execute({
      command: "less", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource("skip\nmatch\ntail\n"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected);
  });
}

test("less sync entry point distinguishes line-number option case", () => {
  const input = new TextEncoder().encode("one\ntwo\n");
  assert.equal(evalSyncLess(input, ["-N", "--line-numbers"]), "one\ntwo\n");
  assert.equal(evalSyncLess(input, ["--LINE-NUMBERS"]), "     1  one\n     2  two\n");
});
