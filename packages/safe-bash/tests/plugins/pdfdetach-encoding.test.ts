import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfinfoCommands } from "../../src/commands/pdfinfo/index.js";

it("preserves Latin1 attachment listing bytes through shell redirection", async () => {
  const doc = PdfDocument.create();
  doc.addPage();
  const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), new Uint8Array([42])));
  const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString("é"), EF: cosDict({ F: stream }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("key"), spec]) }) }));
  const input = doc.save(), fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdfinfoCommands());
  try {
    await writeFuseFile(fs, "/in.pdf", input);
    const result = await shell.exec("pdfdetach -list -enc Latin1 /in.pdf > /listing");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.deepEqual(await readFuseFile(fs, "/listing"), new Uint8Array(Buffer.from("1 embedded files\n1: é\n", "latin1")));
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
