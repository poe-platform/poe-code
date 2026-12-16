import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createPdfseparateCommand, runPdfseparateCli } from "./index.js";

for (const retained of [false, true]) it(`reports extraction errors as exit 99 without overwriting files (retained=${retained})`, async () => {
  const source = PdfDocument.create(), page = source.addPage();
  dictSet(source.cos.resolveDict(source.cos.rootRef)!, "Threads", cosArray([]));
  dictSet(page.dict, "B", cosArray([cosNumber(1)]));
  const bytes = source.save(), previous = new TextEncoder().encode("keep destination");
  const args = ["in.pdf", "out.pdf"], stderr = "Syntax Error: Could not extract page(s) from damaged file ('in.pdf')\n";
  if (!retained) {
    const files = new Map([["in.pdf", bytes], ["out.pdf", previous]]);
    assert.deepEqual(await runPdfseparateCli(args, files), { exitCode: 99, stdout: "", stderr });
    assert.deepEqual(files, new Map([["in.pdf", bytes], ["out.pdf", previous]]));
    return;
  }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", bytes); await writeFuseFile(fs, "/out.pdf", previous);
  let diagnostic = "";
  try {
    const result = await createPdfseparateCommand().execute({
      command: "pdfseparate", args, fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 99); assert.equal(diagnostic, stderr);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), bytes); assert.deepEqual(await readFuseFile(fs, "/out.pdf"), previous);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await fs.destroy(); }
});
