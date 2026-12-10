import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function fixture(properties: string): Uint8Array {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <style:style style:name="cell" style:family="table-cell"><style:text-properties fo:font-weight="bold" fo:font-style="italic"/></style:style>
        <style:style style:name="span" style:family="text"><style:text-properties ${properties}/></style:style>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell table:style-name="cell" office:value-type="string"><text:p>Ж<text:span text:style-name="span">Я</text:span>Ю</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body>
    </office:document-content>`)
  });
}

for (const route of ["command", "async"]) {
  for (const properties of ['', 'style:text-position="0% 100%"', 'fo:font-weight="normal"', 'fo:color="#ff0000"', 'fo:font-family="Arial Cyr" fo:font-size="8pt"', 'fo:font-weight="normal" fo:font-style="normal" style:text-position="0% 100%" fo:color="#ff0000"']) {
    it(`${route} paints ODS inline properties: ${properties || "unstyled"}`, async () => {
      const bytes = fixture(properties), original = bytes.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.ods", bytes]]);
      await writeFuseFile(fs, "/input.ods", bytes);
      const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.ok(pdf.extractText().includes("ЖЯЮ"));
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const before = glyphs.find(g => g.unicode === "Ж")!, span = glyphs.find(g => g.unicode === "Я")!, after = glyphs.find(g => g.unicode === "Ю")!;
      assert.ok(before.fontName?.includes("Bold"));
      assert.equal(span.fontName?.includes("Bold"), !properties.includes('font-weight="normal"'));
      if (properties.includes('font-style="normal"')) assert.ok(!span.fontName?.includes("Italic"));
      assert.deepEqual(span.color, properties.includes('color="#ff0000"') ? {r: 1, g: 0, b: 0} : before.color);
      assert.deepEqual(after.color, before.color);
      assert.equal(after.fontName, before.fontName);
      assert.deepEqual(route === "async" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), original);
    });
  }
  for (const properties of ['style:text-position="super 58%"', 'style:text-line-through-style="solid"', 'fo:font-weight="500"']) {
    it(`${route} rejects unsupported inline effects without replacing output: ${properties}`, async () => {
      const saved = encode("existing PDF destination"), fs = createMemoryFuseFileSystem(), files = new Map([["/input.ods", fixture(properties)], ["/input.pdf", saved]]);
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      let stderr = "";
      const args = ["--convert-to", "pdf", "/input.ods"];
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 1);
      assert.ok(("stderr" in result ? result.stderr : stderr).includes(properties.includes("text-position") ? "text-position" : "PDF rich-text"));
      assert.deepEqual(route === "async" ? files.get("/input.pdf") : await readFuseFile(fs, "/input.pdf"), saved);
    });
  }
}
