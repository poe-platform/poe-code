import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "../tests/helpers.js";

// Recorded with XZ Utils 5.8.3; the archive contains "hello\n".
const archive = Buffer.from("/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAFaGVsbG8KAAAApWCX8ZT2/eAAAR4GwS+kHR+2830BAAAAAARZWg==", "base64");
const verbose = "  Streams:           1\n  Blocks:            1\n  Compressed size:   64 B\n  Uncompressed size: 6 B\n  Ratio:             ---\n  Check:             CRC64\n  Stream Padding:    0 B\n  Streams:\n    Stream    Blocks      CompOffset    UncompOffset        CompSize      UncompSize  Ratio  Check      Padding\n         1         1               0               0              64               6    ---  CRC64            0\n  Blocks:\n    Stream     Block      CompOffset    UncompOffset       TotalSize      UncompSize  Ratio  Check\n         1         1              12               0              32               6  5.333  CRC64\n";
const veryVerbose = "  Streams:           1\n  Blocks:            1\n  Compressed size:   64 B\n  Uncompressed size: 6 B\n  Ratio:             ---\n  Check:             CRC64\n  Stream Padding:    0 B\n  Streams:\n    Stream    Blocks      CompOffset    UncompOffset        CompSize      UncompSize  Ratio  Check      Padding\n         1         1               0               0              64               6    ---  CRC64            0\n  Blocks:\n    Stream     Block      CompOffset    UncompOffset       TotalSize      UncompSize  Ratio  Check      CheckVal          Header  Flags        CompSize    MemUsage  Filters\n         1         1              12               0              32               6  5.333  CRC64      e0fdf694f19760a5      12  --                 10       9 MiB  --lzma2=dict=8MiB\n  Memory needed:     9 MiB\n  Sizes in headers:  No\n  Minimum XZ Utils version: 5.0.0\n";
const totals = "  Number of files:   2\n  Streams:           2\n  Blocks:            2\n  Compressed size:   128 B\n  Uncompressed size: 12 B\n  Ratio:             ---\n  Check:             CRC64\n  Stream Padding:    0 B\n";
const veryVerboseTotals = "  Number of files:   2\n  Streams:           2\n  Blocks:            2\n  Compressed size:   128 B\n  Uncompressed size: 12 B\n  Ratio:             ---\n  Check:             CRC64\n  Stream Padding:    0 B\n  Memory needed:     9 MiB\n  Sizes in headers:  No\n  Minimum XZ Utils version: 5.0.0\n";

const cases: { args: string[]; stdout: string; stderr: string; exitCode: number }[] = [];
for (const [flag, statistics, summary] of [["-lv", verbose, totals], ["-lvv", veryVerbose, veryVerboseTotals]] as const) {
  for (const failure of ["missing.xz", "bad.xz"]) {
    const reason = failure === "missing.xz" ? "No such file or directory" : "Compressed data is corrupt";
    const stderr = `xz: ${failure}: ${reason}\n`;
    cases.push(
      { args: [flag, failure], stdout: `${failure} (1/1)\n`, stderr, exitCode: 1 },
      { args: [flag, failure, "good.xz"], stdout: `${failure} (1/2)\n\ngood.xz (2/2)\n${statistics}`, stderr, exitCode: 1 },
      { args: [flag, "good.xz", failure], stdout: `good.xz (1/2)\n${statistics}\n${failure} (2/2)\n`, stderr, exitCode: 1 },
      { args: [flag, "good.xz", failure, "good.xz"], stdout: `good.xz (1/3)\n${statistics}\n${failure} (2/3)\n\ngood.xz (3/3)\n${statistics}\nTotals:\n${summary}`, stderr, exitCode: 1 },
    );
  }
  cases.push(
    { args: [flag, "good.xz", "good.xz"], stdout: `good.xz (1/2)\n${statistics}\ngood.xz (2/2)\n${statistics}\nTotals:\n${summary}`, stderr: "", exitCode: 0 },
    { args: [flag, "missing.xz", "bad.xz"], stdout: "missing.xz (1/2)\n\nbad.xz (2/2)\n", stderr: "xz: missing.xz: No such file or directory\nxz: bad.xz: Compressed data is corrupt\n", exitCode: 1 },
  );
}
cases.push({"args": ["-l", "bad.xz"], "stdout": "", "stderr": "xz: bad.xz: Compressed data is corrupt\n", "exitCode": 1});
cases.push({"args": ["--robot", "-l", "bad.xz"], "stdout": "totals\t0\t0\t0\t0\t---\tNone\t0\t0\n", "stderr": "xz: bad.xz: Compressed data is corrupt\n", "exitCode": 1});
cases.push({"args": ["-l", "missing.xz", "good.xz"], "stdout": "Strms  Blocks   Compressed Uncompressed  Ratio  Check   Filename\n    1       1         64 B          6 B    ---  CRC64   good.xz\n", "stderr": "xz: missing.xz: No such file or directory\n", "exitCode": 1});
cases.push({"args": ["--robot", "-l", "missing.xz", "good.xz"], "stdout": "name\tgood.xz\nfile\t1\t1\t64\t6\t---\tCRC64\t0\ntotals\t1\t1\t64\t6\t---\tCRC64\t0\t1\n", "stderr": "xz: missing.xz: No such file or directory\n", "exitCode": 1});

for (const expected of cases) {
  test(`XZ listing retains failed operands: ${expected.args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    const corrupt = archive.subarray(0, archive.length - 7);
    try {
      await writeFuseFile(fs, "/good.xz", archive);
      await writeFuseFile(fs, "/bad.xz", corrupt);
      const result = await run("xz", expected.args, chunks(), {
        fs,
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
      assert.equal(result.exitCode, expected.exitCode);
      assert.equal(result.stderr, expected.stderr);
      assert.equal(result.stdout.toString(), expected.stdout);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/good.xz")), archive);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/bad.xz")), corrupt);
      assert.equal(reserved, 0);
    } finally {
      await fs.destroy();
    }
  });
}
