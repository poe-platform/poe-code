import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLessCommand } from "./index.js";

for (const [args, expected] of [
  [["-o", "output.log"], { exitCode: 1, stdout: "", stderr: "less: unsupported option: -o\n" }],
  [["--pattern"], { exitCode: 1, stdout: "", stderr: "less: pattern required after --pattern\n" }],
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
