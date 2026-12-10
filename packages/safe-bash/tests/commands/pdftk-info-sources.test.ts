import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, standardCommands } from "../../src/index.js";
import { pdftkPlugin } from "../../src/commands/pdftk/index.js";

for (const operation of ["update_info", "update_info_utf8"]) {
  for (const source of ["info.txt", "-", "/dev/stdin", "/dev/fd/0", "process-substitution", "pipeline"]) {
    it(`pdftk ${operation} reads metadata from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const doc = PdfDocument.create(); doc.addPage();
      const input = doc.save();
      await writeFuseFile(fs, "/in.pdf", input);
      const info = "InfoBegin\nInfoKey: Title\nInfoValue: Łódź 😀\n";
      const data = new TextEncoder().encode(info);
      await writeFuseFile(fs, "/info.txt", data);
      const shell = new Shell({ fs }).use(standardCommands()).use(pdftkPlugin({ limits: { maxInputBytes: input.length + data.length } }));
      try {
        const operand = source === "process-substitution" ? "<(cat /info.txt)" : source;
        const result = await shell.exec(source === "pipeline"
          ? `cat /info.txt | pdftk /in.pdf ${operation} /dev/stdin output /out.pdf`
          : `pdftk /in.pdf ${operation} ${operand} output /out.pdf <<'EOF'\n${info}EOF`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(PdfDocument.load(await readFuseFile(fs, "/out.pdf")).getMetadata().title, "Łódź 😀");
      } finally { await shell.dispose(); }
    });
  }
}

for (const source of ["/info.txt", "/dev/stdin", "<(cat /info.txt)"]) {
  it(`pdftk enforces the metadata byte budget for ${source} before replacing output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const doc = PdfDocument.create(); doc.addPage();
    const input = doc.save();
    const info = "InfoKey: Title\nInfoValue: Updated\n";
    const data = new TextEncoder().encode(info);
    await writeFuseFile(fs, "/in.pdf", input);
    await writeFuseFile(fs, "/info.txt", data);
    await writeFuseFile(fs, "/out.pdf", input);
    const shell = new Shell({ fs }).use(standardCommands()).use(pdftkPlugin({ limits: { maxInputBytes: input.length + data.length - 1 } }));
    try {
      const result = await shell.exec(`pdftk /in.pdf update_info_utf8 ${source} output /out.pdf <<'EOF'\n${info}EOF`);
      assert.notEqual(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/out.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
    } finally { await shell.dispose(); }
  });
}
