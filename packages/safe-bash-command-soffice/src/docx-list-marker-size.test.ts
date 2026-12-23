import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["sync", "bytes", "file", "command"] as const) {
  for (const [defaults, bodySize, explicit, override] of [[11, 8, 0, false], [11, 12, 0, false], [11, 24, 0, false], [8, 8, 0, false], [24, 24, 0, false], [11, 12, 16, false], [11, 12, 48, true]] as const) {
    it(`resolves list label size ${defaults}/${bodySize}/${explicit}, override=${override} (${route})`, async () => {
      const level = (size: number) => `<w:lvl w:ilvl="0"><w:start w:val="999"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>${size ? `<w:rPr><w:sz w:val="${size * 2}"/></w:rPr>` : ""}</w:lvl>`;
      const input = createStoredZipArchive(Object.fromEntries(Object.entries({
        "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${[1, 2].map(() => '<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Body body body body body body body body body body body body body body body body</w:t></w:r></w:p>').join("")}<w:sectPr><w:pgSz w:w="6000"/></w:sectPr></w:body></w:document>`,
        "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="${defaults * 2}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/>${defaults === bodySize ? "" : `<w:rPr><w:sz w:val="${bodySize * 2}"/></w:rPr>`}</w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Normal"/></w:style></w:styles>`,
        "word/numbering.xml": `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1">${level(override ? 16 : explicit)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? `<w:lvlOverride w:ilvl="0">${level(explicit)}</w:lvlOverride>` : ""}</w:num></w:numbering>`
      }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
      const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.docx", input);
        const args = ["--convert-to", "pdf", "/input.docx"];
        let stderr = "";
        const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
        const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
        const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
        const labels = glyphs.filter(g => "0123456789.".includes(g.unicode));
        assert.equal(labels.map(g => g.unicode).join(""), "999.1000.");
        assert.ok(labels.every(g => g.fontSize === (explicit || bodySize)), JSON.stringify(labels.map(g => [g.unicode, g.fontSize])));
        assert.ok(glyphs.filter(g => "Bodybody".includes(g.unicode)).every(g => g.fontSize === bodySize));
        assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 2, "body wraps");
        assert.ok(glyphs.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 246.002), "sized labels and body fit the page");
        assert.deepEqual(files.get("/input.docx"), original);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      } finally { await fs.destroy(); }
    });
  }
}
