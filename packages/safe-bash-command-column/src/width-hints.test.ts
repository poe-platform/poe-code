import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";

async function run(args: readonly string[], input: string, options: ColumnCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const result = await createColumnCommand(options).execute({
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Width hints follow libsmartcols 2.39.3's documented layout rules. Its CLI
// sometimes ignores width after an unrelated errno, or when width is last.
// Keep this portable command independent of terminal state and property order.
for (const definition of ["name=A,width=5", "width=5,name=A", "name=A,width=5,strictwidth"]) {
  test(`column accepts and applies ${definition}`, async () => {
    assert.deepEqual(await run(["-t", "-c", "20", "-C", definition, "-C", "name=B"], "a x\nbb y\n"), {
      exitCode: 0, stdout: "A      B\na      x\nbb     y\n", stderr: "",
    });
  });
}

// Recorded using util-linux column 2.39.3 with -c and terminal output.
for (const [name, args, input, stdout] of [
  ["long cells", ["-c", "20", "-C", "name=A,width=5,strictwidth"], "abcdefghij x\nb y\n", "A           B\nabcdefghij  x\nb           y\n"],
  ["strict heading", ["-c", "20", "-C", "name=HEADING,width=5,strictwidth"], "a x\nbb y\n", "HEADING\n    B\na   x\nbb  y\n"],
  ["truncation", ["-c", "8", "-C", "name=A,width=5,trunc"], "abcdefghij x\nb y\n", "A      B\nabcde  x\nb      y\n"],
  ["wrapping", ["-c", "8", "-C", "name=A,width=5,wrap"], "abcdefghij x\nb y\n", "A      B\nabcde  x\nfghij  \nb      y\n"],
  ["relative maxout", ["-c", "20", "-m", "-C", "name=A,width=0.5,right"], "a x\nbb y\n", "            A  B    \n            a  x    \n           bb  y    \n"],
  ["relative wrapping", ["-c", "12", "-C", "name=A,width=0.5,wrap"], "abcdefghijk x\nb y\n", "A          B\nabcdefghi  x\njk         \nb          y\n"],
  ["neighbor without width", ["-C", "name=A,right"], "a x\nbb y\n", " A  B\n a  x\nbb  y\n"],
] as const) {
  test(`column width hint preserves ${name}`, async () => {
    assert.deepEqual(await run(["-t", ...args, "-C", "name=B"], input), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const width of ["", ".", "1.2.3", "-1", "NaN", "Infinity", "5x", "9007199254740992", "6"]) {
  test(`column rejects invalid or over-budget width ${JSON.stringify(width)} before reading`, async () => {
    const result = await run(["-t", "-C", `name=A,width=${width}`, "/missing"], "", { limits: { maxWidth: 5 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("column width"), result.stderr);
    assert.ok(!result.stderr.includes("ENOENT"), result.stderr);
  });
}

test("column width padding respects the output budget", async () => {
  const result = await run(["-t", "-C", "name=A,width=1000000", "-C", "name=B"], "x y\n", { limits: { maxOutputBytes: 32 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "A");
  assert.ok(result.stderr.includes("output padding limit"), result.stderr);
});
