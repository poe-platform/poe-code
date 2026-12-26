import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createColumnCommand } from "./index.js";

async function run(selectors: readonly string[]) {
  let stdout = "", stderr = "";
  const result = await createColumnCommand().execute({
    command: "column", args: ["-t", "-s", ":", "-N", "A,B,C", ...selectors],
    cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource("a:longer:1\nbb:x:200\n"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

const unchanged = "A   B       C\na   longer  1\nbb  x       200\n";

// Recorded util-linux 2.39.3 outputs with LC_ALL=C.UTF-8; no native dependency in CI.
for (const [flag, stdout] of [
  ["-H", "B\nlonger\nx\n"],
  ["-R", " A  B         C\n a  longer    1\nbb  x       200\n"],
  ["-T", unchanged],
  ["-W", unchanged],
  ["-E", unchanged],
  ["-O", "A   C    B\na   1    longer\nbb  200  x\n"],
] as const) {
  for (const list of ["A,C", ",A,C", "A,C,", "A,,C", ",,A,,,C,,", "1,,3"]) {
    test(`column skips empty ${flag} selector entries: ${list}`, async () => {
      assert.deepEqual(await run([flag, list]), { exitCode: 0, stdout, stderr: "" });
    });
  }

  test(`column accepts empty ${flag} lists and rejects nonempty unknown names`, async () => {
    for (const list of ["", ",,,"]) {
      assert.deepEqual(await run([flag, list]), { exitCode: 0, stdout: unchanged, stderr: "" });
    }
    for (const list of ["A,MISSING", "A,,MISSING"]) {
      assert.deepEqual(await run([flag, list]), {
        exitCode: 1, stdout: "", stderr: "column: EINVAL: undefined column name 'MISSING'\n",
      });
    }
  });
}

for (const [selectors, stdout] of [
  [["-H", ",C,,-1,"], "A\na\nbb\n"],
  [["-H", ",C,", "-O", ",-1,,1,"], "B       A\nlonger  a\nx       bb\n"],
  [["-R", ",1-3,"], " A       B    C\n a  longer    1\nbb       x  200\n"],
  [["-O", ",C,,A,"], "C    A   B\n1    a   longer\n200  bb  x\n"],
  [["-H", ",2-3,,-1,"], "\n\n\n"],
] as const) {
  test(`column preserves selector ordering, ranges and last-visible: ${selectors.join(" ")}`, async () => {
    assert.deepEqual(await run(selectors), { exitCode: 0, stdout, stderr: "" });
  });
}

test("column retains repeated-option accumulation around empty selector entries", async () => {
  for (const selectors of [
    ["-H", ",A,", "-H", ",C,"],
    ["-H", ",C,", "-H", ",-1,"],
  ]) {
    assert.deepEqual(await run(selectors), {
      exitCode: 0, stdout: selectors[1] === ",A," ? "B\nlonger\nx\n" : "A\na\nbb\n", stderr: "",
    });
  }
});
