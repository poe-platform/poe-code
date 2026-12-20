import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfdetachCommand } from "../../src/commands/pdfinfo/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

// The damaged PDF retains 2,046 of the 4,096 bytes in a stored DEFLATE block.
// Poppler 24.02.0, pypdf 7.2.0 and Python zlib independently recovered this prefix.
// Keep the original pair: rebuilding it with a PDF writer can repair the stream.
const prefix = new Uint8Array(readFileSync(new URL("../fixtures/pdfdetach-truncated/expected-prefix.bin", import.meta.url)));

for (const damaged of [false, true]) test(`bundled pdfdetach preserves ${damaged ? "recoverable" : "intact"} attachment bytes`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`../fixtures/pdfdetach-truncated/${damaged ? "tiny-incomplete" : "tiny"}.pdf`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("KEEP");
  const small = new TextEncoder().encode("SMALL ATTACHMENT\n");
  const command = createPdfdetachCommand();
  let live = 0;
  try {
    await mkdirFusePath(fs, "/out");
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    for (const selection of [["-list"], ["-save", "1"], ["-savefile", "large.bin"], ["-save", "2"], ["-savefile", "small.txt"], ["-saveall"]]) {
      for (const name of ["large.bin", "small.txt"]) await writeFuseFile(fs, `/out/${name}`, original);
      let stdout = "", stderr = "";
      const largeSelected = selection[0] === "-saveall" || selection[1] === "1" || selection[1] === "large.bin";
      const destination = selection[0] === "-saveall" ? "/out" : `/out/${largeSelected ? "large.bin" : "small.txt"}`;
      const result = await command.execute({
        command: "pdfdetach", args: [...selection, "-o", destination, "/in.pdf"], fs, cwd: "/", env: { TMPDIR: "/scratch" },
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, selection[0] === "-list" ? "2 embedded files\n1: large.bin\n2: small.txt\n" : "");
      const largeOutput = await readFuseFile(fs, "/out/large.bin");
      if (largeSelected) {
        assert.equal(largeOutput.length, damaged ? 2046 : 4096);
        assert.deepEqual(largeOutput.subarray(0, prefix.length), prefix);
        assert.equal(createHash("sha256").update(largeOutput).digest("hex"), damaged
          ? "8d52fa3feaab5bd7de57aa8fe11c1cf7be2f6b402acc4475cb7e7f167694776e"
          : "1373193837c469fc308d080ad5f65594154a235e3609aaf6cb931222fe180ccc");
      } else assert.deepEqual(largeOutput, original);
      const smallSelected = selection[0] === "-saveall" || selection[1] === "2" || selection[1] === "small.txt";
      assert.deepEqual(await readFuseFile(fs, "/out/small.txt"), smallSelected ? small : original);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      assert.equal(live, 0);
    }
  } finally { await fs.destroy(); }
});
