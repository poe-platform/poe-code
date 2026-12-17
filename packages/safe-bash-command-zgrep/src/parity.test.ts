import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZgrepCommand } from "./index.js";

async function run(args: string[], files: Record<string, Uint8Array>, stdin = "") {
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of Object.entries(files)) await writeFuseFile(fs, name, bytes);
  let stdout = "", stderr = "";
  const result = await createZgrepCommand().execute({
    command: "zgrep", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(stdin), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  for (const [name, bytes] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, name), new Uint8Array(bytes));
  return { ...result, stdout, stderr };
}

const plain = Buffer.from("hit\nmiss\nHIT again\n");
const files = {
  "/a.gz": gzipSync(plain), "/plain": plain, "/patterns": Buffer.from("hit\n"),
  "/members.gz": Buffer.concat([gzipSync("hi"), gzipSync("t\nhit 2\n")]),
};
for (const [args, stdout] of [
  [["hit", "/a.gz"], "hit\n"],
  [["-in", "hit", "/a.gz"], "1:hit\n3:HIT again\n"],
  [["-c", "hit", "/a.gz", "/plain"], "/a.gz:1\n/plain:1\n"],
  [["-h", "hit", "/a.gz", "/plain"], "hit\nhit\n"],
  [["-l", "hit", "/a.gz", "/plain"], "/a.gz\n/plain\n"],
  [["-H", "--label=custom", "hit", "/a.gz"], "custom:hit\n"],
  [["-n", "hit", "/members.gz"], "1:hit\n2:hit 2\n"],
  [["-f", "/patterns", "/a.gz"], "hit\n"],
] as const) test(`zgrep ${args.join(" ")}`, async () => {
  assert.deepEqual(await run([...args], files), { exitCode: 0, stdout, stderr: "" });
});

for (const damage of ["CRC", "trailer"] as const) test(`zgrep ${damage} errors preserve output and respect quiet consumers`, async () => {
  let compressed = gzipSync("hit\nmiss\n");
  if (damage === "CRC") compressed[compressed.length - 8]! ^= 1;
  else compressed = compressed.subarray(0, -4);
  const result = await run(["hit", "/a.gz"], { "/a.gz": compressed });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "hit\n");
  assert.match(result.stderr, damage === "CRC" ? /CRC/u : /unexpected end of file/u);
  assert.deepEqual(await run(["-q", "hit", "/a.gz"], { "/a.gz": compressed }), {
    exitCode: 0, stdout: "", stderr: "",
  });
});

test("zgrep searches forced plain data after a gzip member", async () => {
  const compressed = Buffer.concat([gzipSync("hit\n"), Buffer.from("hit 2\n")]);
  assert.deepEqual(await run(["-n", "hit", "/a.gz"], { "/a.gz": compressed }), {
    exitCode: 0, stdout: "1:hit\n2:hit 2\n", stderr: "",
  });
});

test("zgrep retains errors from later files in quiet mode", async () => {
  const result = await run(["-q", "hit", "/a.gz", "/missing"], files);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /missing/u);
});

// Recorded GNU zgrep (gzip 1.12) results; color auto uses non-terminal output.
for (const [args, stdout, exitCode] of [
  [["-2", "hit", "/a.gz"], "hit\nmiss\nHIT again\n", 0],
  [["-C2", "hit", "/a.gz"], "hit\nmiss\nHIT again\n", 0],
  [["--color", "hit", "/a.gz"], "hit\n", 0],
  [["--colour", "hit", "/a.gz"], "hit\n", 0],
  [["--color=always", "hit", "/a.gz"], "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\n", 0],
  [["--color=never", "hit", "/a.gz"], "hit\n", 0],
  [["-e", "--color", "/a.gz"], "", 1],
  [["--regexp", "-2", "/a.gz"], "", 1],
  [["--", "--color", "/a.gz"], "", 1],
] as const) test(`zgrep option normalization: ${args.join(" ")}`, async () => {
  assert.deepEqual(await run([...args], files), { exitCode, stdout, stderr: "" });
});
