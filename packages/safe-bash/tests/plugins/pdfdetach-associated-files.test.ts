import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfinfoCommands } from "../../src/commands/pdfinfo/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

it("keeps Poppler attachment numbers through shell execution and substitution", async () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  const [tree, catalog, associated, annotation] = ["tree", "catalog", "page", "annotation"].map(name => {
    const stream = doc.cos.allocateObject(cosStream(new TextEncoder().encode(name)));
    return doc.cos.allocateObject(cosDict({ F: cosString(name + ".txt"), EF: cosDict({ F: stream }) }));
  });
  const root = doc.cos.resolveDict(doc.cos.rootRef)!;
  dictSet(root, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("key"), tree!]) }) }));
  dictSet(root, "AF", cosArray([catalog!, tree!]));
  dictSet(page.pageDict, "AF", cosArray([associated!]));
  dictSet(page.pageDict, "Annots", cosArray([cosDict({ Subtype: cosName("FileAttachment"), Rect: cosArray([0, 0, 20, 20].map(value => cosNumber(value))), FS: annotation! })]));
  const input = doc.save(), fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdfinfoCommands()).use(printfCommands());
  try {
    await writeFuseFile(fs, "/in.pdf", input);
    for (const script of ["pdfdetach -list /in.pdf", 'printf "%s\\n" "$(pdfdetach -list /in.pdf)"']) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "2 embedded files\n1: tree.txt\n2: annotation.txt\n", ""]);
    }
    const saved = await shell.exec("pdfdetach -save 2 -o /saved /in.pdf");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/saved")), "annotation");
    const ignored = await shell.exec("pdfdetach -savefile catalog.txt -o /saved /in.pdf");
    assert.deepEqual([ignored.exitCode, ignored.stdout, ignored.stderr], [99, "", "Command Line Error: Invalid file name\n"]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/saved")), "annotation");
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    await assert.rejects(readFuseDirectory(fs, "/tmp"), { code: "ENOENT" });
  } finally { await shell.dispose(); await fs.destroy(); }
});
