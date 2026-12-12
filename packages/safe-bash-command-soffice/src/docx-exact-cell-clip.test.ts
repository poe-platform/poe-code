import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

function document(top: number, bottom: number, rowHeight: number) {
  const cells = ["Table marker", "Cell control"].map(text => `<w:tc><w:tcPr><w:tcW w:w="2160" w:type="dxa"/><w:tcMar><w:top w:w="${top * 20}" w:type="dxa"/><w:bottom w:w="${bottom * 20}" w:type="dxa"/></w:tcMar><w:shd w:fill="DDEEFF"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc>`).join("");
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblW w:w="4320" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2160"/><w:gridCol w:w="2160"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="${rowHeight * 20}" w:hRule="exact"/></w:trPr>${cells}</w:tr></w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>After table</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
}

for (const [height, top, bottom] of [[10, 0, 0], [10, 6, 0], [10, 0, 6], [10, 6, 6], [12, 6, 6], [18, 6, 6], [30, 6, 6]] as const) {
  it(`clips exact ${height}pt cells inside ${top}/${bottom}pt vertical padding`, async () => {
    const backing = createMemoryFuseFileSystem();
    const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
    const input = document(top, bottom, height);
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0);
      assert.equal(pdf.pageCount, 1);
      const display = page.evaluateDisplayList();
      const cell = display.paths.filter(path => path.fillColor).flatMap(path => path.segments.filter(segment => segment.kind === "rect"))[0]!;
      assert.equal(cell.height, height);
      assert.equal(cell.y + cell.height, 720);
      const following = display.glyphs.slice(-11);
      assert.equal(following.map(g => g.unicode).join(""), "After table");
      assert.ok(Math.abs(cell.y - following[0]!.baselineY - 11.3) < 0.1);
      const raster = decodePngImage(page.renderToPng({scale: 4}));
      let visible = 0, padding = 0;
      for (let y = 288; y < (72 + height) * 4; y++) for (let x = Math.ceil((cell.x + 2) * 4); x < (cell.x + cell.width - 2) * 4; x++) {
        const offset = (y * raster.width + x) * 4;
        if (raster.data[offset]! < 100 && raster.data[offset + 1]! < 100 && raster.data[offset + 2]! < 100) {
          if (y < (72 + top) * 4 || y >= (72 + height - bottom) * 4) padding++;
          else visible++;
        }
      }
      assert.equal(padding, 0, "text must not paint in either vertical margin");
      if (height <= top + bottom) assert.equal(visible, 0, "empty content area paints no text");
      else assert.ok(visible > 0, "retain visible portions of overflowing lines");
    } finally {await fs.destroy(); await backing.destroy();}
  });
}

for (const mode of ["negative margin", "infinite margin", "cancel", "publication failure"] as const) {
  it(`preserves source and existing output on ${mode}`, async () => {
    const backing = createMemoryFuseFileSystem();
    const quota = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
    const controller = new AbortController(), failure = new Error(mode);
    const input = document(mode === "negative margin" ? -1 : mode === "infinite margin" ? Infinity : 6, 6, 10);
    const saved = new TextEncoder().encode("existing output");
    let intercepted = false;
    const fs = {...quota,
      async publish(...args: Parameters<NonNullable<typeof quota.publish>>) {
        intercepted = true;
        const source = (async function* () {
          for await (const bytes of args[2]) {
            if (mode === "cancel") controller.abort(failure);
            else throw failure;
            yield bytes;
          }
        })();
        return quota.publish!(args[0], args[1], source, args[3]);
      }
    };
    try {
      await writeFuseFile(quota, "/input.docx", input);
      await writeFuseFile(quota, "/input.pdf", saved);
      const execution = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
        signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      if (mode === "cancel" || mode === "publication failure") await assert.rejects(async () => execution, error => error === failure);
      else assert.notEqual((await execution).exitCode, 0);
      assert.equal(intercepted, mode === "cancel" || mode === "publication failure");
      assert.deepEqual(await readFuseFile(quota, "/input.docx"), input);
      assert.deepEqual(await readFuseFile(quota, "/input.pdf"), saved);
      assert.deepEqual((await readFuseDirectory(quota, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await quota.destroy(); await backing.destroy();}
  });
}
