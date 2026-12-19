import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfimagesCommands } from "../../src/commands/pdfimages/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("pdfimages lists and extracts only the selected, placed appearance through the shell", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
  const image = doc.embedRgbImage(1, 1, Uint8Array.of(10, 20, 30));
  const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  const appearance = doc.cos.allocateObject(cosStream(cosDict({
    BBox: numbers([0, 0, 10, 10]), Resources: cosDict({ XObject: cosDict({ I: image.xobjectRef }) }),
  }), new TextEncoder().encode("10 0 0 10 0 0 cm /I Do")));
  dictSet(page.pageDict, "Resources", cosDict({
    Pattern: cosDict({ P: appearance }),
    Font: cosDict({ F: cosDict({ Subtype: cosName("Type3"), CharProcs: cosDict({ A: appearance }) }) }),
  }));
  dictSet(page.pageDict, "Annots", cosArray([cosDict({
    Type: cosName("Annot"), Subtype: cosName("Stamp"),
    Rect: numbers([20, 30, 40, 60]), AS: cosName("On"),
    AP: cosDict({ N: cosDict({ On: appearance, Off: appearance }) }),
  })]));
  const input = doc.save(), fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdfimagesCommands()).use(printfCommands());
  try {
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const listed = await shell.exec('images=$(pdfimages -list /in.pdf); printf "%s" "$images"');
    assert.equal(listed.exitCode, 0, listed.stderr); assert.equal(listed.stderr, "");
    const rows = listed.stdout.split("\n").slice(2);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.trim().split(/\s+/).slice(12, 14), ["4", "2"]);
    const extracted = await shell.exec("pdfimages -print-filenames /in.pdf /image");
    assert.deepEqual([extracted.exitCode, extracted.stdout, extracted.stderr], [0, "/image-000.ppm\n", ""]);
    assert.deepEqual(await readFuseFile(fs, "/image-000.ppm"), new Uint8Array([...new TextEncoder().encode("P6\n1 1\n255\n"), 10, 20, 30]));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["image-000.ppm", "in.pdf", "scratch"]);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
