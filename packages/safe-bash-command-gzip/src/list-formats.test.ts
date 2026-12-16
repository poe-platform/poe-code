import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createGzipCommand } from "./index.js";
import { chunks, helloMember, run } from "./test-helpers.js";

// Recorded with GNU gzip 1.12, LC_ALL=C, TZ=UTC. Legacy streams are decoded
// to count their size; their CRC is unknown even for ZIP entries with a CRC.
const header = "method  crc     date  time           compressed        uncompressed  ratio uncompressed_name\n";
const fixtures = [
  ["compress", "1f9d9068cab061f34601", "compr ffffffffffffffff Jan  1 00:00                  10                   6 -66.7% stdout\n"],
  ["pack", "1f1e00000004020100414285", "pack  ffffffffffffffff Jan  1 00:00                  12                   4 -200.0% stdout\n"],
  ["LZH", "1fa0000400000410000000", "lzh   ffffffffffffffff Jan  1 00:00                  11                   4 -175.0% stdout\n"],
  ["ZIP", "504b03041400000008000000215020303a3608000000060000000100000066cb48cdc9c9e70200504b010214031400000008000000215020303a36080000000600000001000000000000000000000080010000000066504b050600000000010001002f000000270000000000", "defla ffffffffffffffff Jan  1 00:00                 108                   6 -1700.0% stdout\n"],
  ["historical gzip", "1f9e0800000000000003cb48cdc9c9e7020020303a3606000000", "defla 363a3020 Jan  1 00:00                  26                   6 -33.3% stdout\n"],
] as const;

for (const [format, hex, line] of fixtures) {
  test(`gzip lists ${format} across single-byte chunks`, async () => {
    const result = await run("gzip", ["-lv"], chunks(...Array.from(Buffer.from(hex, "hex"), byte => Uint8Array.of(byte))));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.toString(), header + line);
  });
}

test("legacy and gzip file listings preserve sources and report combined totals", async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = Buffer.from(fixtures[0][1], "hex");
  await writeFuseFile(fs, "/legacy.Z", compressed);
  await writeFuseFile(fs, "/f.gz", helloMember);
  await writeFuseFile(fs, "/legacy", Buffer.from("keep"));
  await setattrFusePath(fs, "/legacy.Z", { mtimeNs: 1735689600000000000n });
  const verbose = await run("gzip", ["-lvN", "legacy.Z"], undefined, { fs });
  assert.equal(verbose.exitCode, 0, verbose.stderr);
  assert.equal(verbose.stdout.toString(), header + fixtures[0][2].replace("stdout", "legacy"));
  const result = await run("gzip", ["-l", "legacy.Z", "f.gz"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), "         compressed        uncompressed  ratio uncompressed_name\n"
    + "                 10                   6 -66.7% legacy\n"
    + "                 26                   6 -33.3% f\n"
    + "                 36                  12 -50.0% (totals)\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/legacy.Z")), compressed);
  assert.equal(Buffer.from(await readFuseFile(fs, "/legacy")).toString(), "keep");
});

for (const command of ["gunzip", "zcat"]) {
  test(`${command} shares quiet legacy listing`, async () => {
    const result = await run(command, ["-ql"], chunks(Buffer.from(fixtures[0][1], "hex")));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.toString(), "                 10                   6 -66.7% stdout\n");
  });
}

test("legacy listing rejects invalid and truncated streams without printing an entry", async () => {
  for (const hex of ["1f9d", "1f9dff", "1f1e", "504b0304", "504b7878", "1f9e0900000000000003"]) {
    const result = await run("gzip", ["-lf"], chunks(Buffer.from(hex, "hex")));
    assert.equal(result.exitCode, 1, hex);
    assert.notEqual(result.stderr, "", hex);
    assert.equal(result.stdout.length, 0, hex);
  }
});

test("legacy listing shares the cumulative decoded byte limit across operands", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(fixtures[0][1], "hex");
  await writeFuseFile(fs, "/a.Z", bytes);
  await writeFuseFile(fs, "/b.Z", bytes);
  let stdout = "";
  let stderr = "";
  const result = await createGzipCommand({ maxDecodedBytes: 11 }).execute({
    command: "gzip", args: ["-ql", "a.Z", "b.Z"], stdin: chunks(), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "                 10                   6 -66.7% a\n");
  assert.match(stderr, /decoded byte limit/u);
  for (const file of ["/a.Z", "/b.Z"]) assert.deepEqual(Buffer.from(await readFuseFile(fs, file)), bytes);
});

test("legacy listing preserves cancellation and closes its input", async () => {
  const controller = new AbortController();
  const reason = new Error("stop listing legacy input");
  let closed = false;
  const source = (async function* () {
    try {
      yield Buffer.from("1f9d90", "hex");
      controller.abort(reason);
      yield Buffer.from("68cab061f34601", "hex");
    } finally { closed = true; }
  })();
  await assert.rejects(run("gzip", ["-l"], source, { signal: controller.signal }), error => error === reason);
  assert.ok(closed);
});
