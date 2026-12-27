import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "../tests/helpers.js";

// Recorded with XZ Utils 5.8.3, LC_ALL=C.UTF-8; the archive contains "hello\n".
const archive = Buffer.from("/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAFaGVsbG8KAAAApWCX8ZT2/eAAAR4GwS+kHR+2830BAAAAAARZWg==", "base64");
const listings = [
  {
    args: ["-l"],
    stdout: "Strms  Blocks   Compressed Uncompressed  Ratio  Check   Filename\n    1       1         64 B          6 B    ---  CRC64   plain.xz\n",
  },
  {
    args: ["-lv"],
    stdout: "plain.xz (1/1)\n  Streams:           1\n  Blocks:            1\n  Compressed size:   64 B\n  Uncompressed size: 6 B\n  Ratio:             ---\n  Check:             CRC64\n  Stream Padding:    0 B\n  Streams:\n    Stream    Blocks      CompOffset    UncompOffset        CompSize      UncompSize  Ratio  Check      Padding\n         1         1               0               0              64               6    ---  CRC64            0\n  Blocks:\n    Stream     Block      CompOffset    UncompOffset       TotalSize      UncompSize  Ratio  Check\n         1         1              12               0              32               6  5.333  CRC64\n",
  },
  {
    args: ["--robot", "-l"],
    stdout: "name\tplain.xz\nfile\t1\t1\t64\t6\t---\tCRC64\t0\ntotals\t1\t1\t64\t6\t---\tCRC64\t0\t1\n",
  },
  {
    args: ["--robot", "-lv"],
    stdout: "name\tplain.xz\nfile\t1\t1\t64\t6\t---\tCRC64\t0\nstream\t1\t1\t0\t0\t64\t6\t---\tCRC64\t0\nblock\t1\t1\t1\t12\t0\t32\t6\t5.333\tCRC64\ntotals\t1\t1\t64\t6\t---\tCRC64\t0\t1\n",
  },
];
const names = [
  ["plain.xz", "plain.xz"],
  ["space name.xz", "space name.xz"],
  ["tab\tname.xz", "tab?name.xz"],
  ["line\nname.xz", "line?name.xz"],
  ["carriage\rname.xz", "carriage?name.xz"],
  ["escape\u001bname.xz", "escape?name.xz"],
  ["unicode-猫.xz", "unicode-猫.xz"],
] as const;

for (const { args, stdout } of listings) {
  for (const [name, displayed] of names) {
    test(`XZ ${args.join(" ")} masks only filename controls: ${JSON.stringify(name)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      try {
        await writeFuseFile(fs, `/${name}`, archive);
        const result = await run("xz", [...args, name], chunks(), {
          fs,
          env: { LC_ALL: "C.UTF-8" },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout.toString(), stdout.replace("plain.xz", displayed));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${name}`)), archive);
        assert.equal(reserved, 0);
      } finally {
        await fs.destroy();
      }
    });
  }
}
