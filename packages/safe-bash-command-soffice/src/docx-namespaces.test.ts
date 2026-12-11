import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml } from "@poe-code/office-xml";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createLibreofficeCommand, createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const dimensions = 'w:w="15840" w:h="12240" w:orient="landscape"';
const placements = [
  `xmlns:w="${namespace}" ${dimensions}`,
  `${dimensions} xmlns:w="${namespace}"`,
  dimensions,
  `xmlns:localw="${namespace}" ${dimensions}`,
  `xmlns:w="${namespace}" xmlns:h="urn:unused" ${dimensions}`,
  `xmlns="urn:unused" xmlns:word="${namespace}" word:w="15840" word:h="12240"`
];

for (const attributes of [...placements, `xmlns:w="${namespace}" xmlns="urn:unused"`]) {
  it(`OfficeXml excludes namespace declarations from content attributes: ${attributes}`, async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    const xml = await openRetainedXml(toByteSource(`<w:pgSz ${attributes}/>`), { signal, workingStorage: { fs, directory: "/" } });
    try {
      const indexed = new OfficeXml(xml, storage, signal);
      await indexed.retain();
      const elements = indexed.elements(0, indexed.count, ["pgSz"], true);
      const element = (await elements.next()).value;
      assert.ok(element);
      const width = await indexed.attribute(element, "w");
      if (attributes.includes('="15840"')) {
        assert.ok(width);
        let value = "";
        for await (const bytes of xml.value(width, true)) value += new TextDecoder().decode(bytes);
        assert.equal(value, "15840");
      } else assert.equal(width, undefined);
      assert.equal(await indexed.attribute(element, "xmlns"), undefined);
      assert.equal(await indexed.attribute(element, "localw"), undefined);
    } finally {
      await xml.close();
      await storage.close();
    }
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

for (const mode of ["sync", "async", "retained", "soffice", "libreoffice"] as const) {
  for (const attributes of ["fixture", ...placements, `xmlns:w="${namespace}" w:w="bad" w:h="12240"`]) {
    it(`preserves DOCX namespace-independent page geometry and text (${mode}, ${attributes})`, async () => {
      const input = attributes === "fixture"
        ? await readFile(new URL("./fixtures/docx-namespaces/landscape.docx", import.meta.url))
        : createStoredZipArchive({ "word/document.xml": new TextEncoder().encode(
          `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>First page</w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>Second page</w:t></w:r></w:p><w:sectPr><w:pgSz ${attributes}/></w:sectPr></w:body></w:document>`
        ) });
      const previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem();
      const files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
      await writeFuseFile(fs, "/doc.docx", input);
      await writeFuseFile(fs, "/doc.pdf", previous);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
      let stderr = "";
      const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = mode === "sync" ? runSofficeCliSync(args, files)
        : mode === "async" ? await runSofficeCli(args, files)
        : mode === "retained" ? await runSofficeFileCli(args, { filesystem: fs, ...sinks })
        : await (mode === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({
          command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
        });
      const invalid = attributes.includes('w:w="bad"');
      assert.equal(result.exitCode, invalid ? 1 : 0, stderr || ("stderr" in result ? result.stderr : ""));
      const output = mode === "sync" || mode === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
      if (invalid) assert.deepEqual(output, previous);
      else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const page = pdf.getPage(0);
        assert.equal(page.width, 792);
        assert.equal(page.height, 612);
        assert.equal(page.extractText().trim(), "First page\nSecond page");
      }
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), new Uint8Array(input));
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    });
  }
}
