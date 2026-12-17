import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

// Zstandard v1.5.7 documented batch contract; no host reference commands.
test("zstd combines file lists and recursion, then unzstd decodes into a flat directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/tree/sub", { recursive: true });
  await mkdirFusePath(fs, "/work/decoded");
  await writeFuseFile(fs, "/work/tree/a", Buffer.from("alpha"));
  await writeFuseFile(fs, "/work/tree/sub/b", Buffer.from("beta"));
  await writeFuseFile(fs, "/work/list", Buffer.from("tree\n"));
  const context = { fs, cwd: "/work" };
  const encoded = await run("zstd", ["-q", "-r", "--filelist=list", "--output-dir-mirror", "encoded"], chunks(), context);
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stdout.length, 0);
  assert.equal(encoded.stderr, "");
  const decoded = await run("unzstd", ["-qr", "--output-dir-flat=decoded", "encoded"], chunks(), context);
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.length, 0);
  assert.equal(decoded.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/decoded/a")).toString(), "alpha");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/decoded/b")).toString(), "beta");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/tree/a")).toString(), "alpha");
  assert.ok((await readFuseFile(fs, "/work/encoded/tree/sub/b.zst")).length);
});

test("recursive zstd retains successful siblings when one destination exists and skips symlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/tree/a", Buffer.from("alpha"));
  await writeFuseFile(fs, "/tree/b", Buffer.from("beta"));
  await writeFuseFile(fs, "/out/a.zst", Buffer.from("keep"));
  await symlinkFusePath(fs, "/tree", "/tree/link");
  const result = await run("zstd", ["-r", "--output-dir-flat=/out", "/tree"], chunks(), { fs });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EEXIST"), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out/a.zst")).toString(), "keep");
  const decoded = await run("zstdcat", ["/out/b.zst"], chunks(), { fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.toString(), "beta");
  await assert.rejects(statFusePath(fs, "/out/link.zst"));
});

test("file lists are read once with multiple positional operands and obey the input budget", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["a", "b", "c"]) await writeFuseFile(fs, "/" + name, Buffer.from(name));
  await writeFuseFile(fs, "/list", Buffer.from("c\n"));
  const result = await run("zstd", ["a", "b", "--filelist", "list"], chunks(), { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  for (const name of ["a", "b", "c"]) assert.ok((await readFuseFile(fs, "/" + name + ".zst")).length);
  const failure = new Error("batch input budget exceeded");
  await assert.rejects(run("zstd", ["-fc", "--filelist=list"], chunks(), {
    fs, inputBudget: { maxBytes: 1, check(total) { if (total > 1) throw failure; } },
  }), error => error === failure);
});

for (const option of ["--filelist", "--output-dir-flat", "--output-dir-mirror"]) {
  test(`${option} requires a nonempty path`, async () => {
    for (const argument of [option, option + "="]) {
      const result = await run("zstd", [argument]);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout.length, 0);
    }
  });
}

test("recursive decoding shares its byte limit and retains sources after partial failure", async () => {
  const { createZstdCommand } = await import("./index.js");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input");
  await mkdirFusePath(fs, "/decoded");
  const frame = Buffer.from("28b52ffd240319000068690a343d5092", "hex");
  await writeFuseFile(fs, "/input/a.zst", frame);
  await writeFuseFile(fs, "/input/b.zst", frame);
  let stderr = "";
  const result = await createZstdCommand({ limits: { maxDecodedBytes: 3 } }, "unzstd").execute({
    command: "unzstd", args: ["-r", "--rm", "--output-dir-flat=/decoded", "/input"],
    cwd: "/", env: {}, fs, stdin: chunks(), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  assert.equal(result.exitCode, 1, stderr);
  assert.ok(stderr.includes("limit"), stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/decoded/a")).toString(), "hi\n");
  await assert.rejects(statFusePath(fs, "/input/a.zst"));
  await assert.rejects(statFusePath(fs, "/decoded/b"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input/b.zst")), frame);
});

test("a malformed file list fails before any file output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", Buffer.from("alpha"));
  await writeFuseFile(fs, "/list", Buffer.from("a\ninvalid\0name\n"));
  const result = await run("zstd", ["--filelist=list"], chunks(), { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("null byte"), result.stderr);
  await assert.rejects(statFusePath(fs, "/a.zst"));
});
