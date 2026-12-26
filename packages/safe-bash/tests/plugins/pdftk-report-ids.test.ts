import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosHexString, serializeCosDocument } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { pdftkCommands } from "../../src/commands/pdftk/index.js";

test("bundled pdftk distinguishes absent document IDs from authored zero IDs", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftkCommands());
  try {
    await mkdirFusePath(fs, "/scratch");
    const doc = PdfDocument.create(); doc.addPage([90, 80]);
    for (const authored of [false, true]) {
      const input = serializeCosDocument({
        objects: [...doc.cos.objects.values()], rootRef: doc.cos.rootRef,
        ...(authored ? { idArray: cosArray([cosHexString(new Uint8Array(16)), cosHexString(new Uint8Array(16))]) } : {}),
      });
      await writeFuseFile(fs, "/in.pdf", input);
      const result = await shell.exec(`pdftk /in.pdf ${authored ? "dump_data" : "dump_data_utf8"}`);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "Warning: no info dictionary found\n");
      assert.equal(result.stdout, (authored ? "PdfID0: 00000000000000000000000000000000\nPdfID1: 00000000000000000000000000000000\n" : "")
        + "NumberOfPages: 1\nPageMediaBegin\nPageMediaNumber: 1\nPageMediaRotation: 0\nPageMediaRect: 0 0 90 80\nPageMediaDimensions: 90 80\n");
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
