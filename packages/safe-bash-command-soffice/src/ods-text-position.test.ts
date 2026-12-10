import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function fixture(position: string, family: "text" | "table-cell" = "text"): Uint8Array {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <style:style style:name="base" style:family="${family}"><style:text-properties style:text-position="${position === "reset" ? "-33% 58%" : position}" fo:font-family="Liberation Sans" fo:font-size="14pt" fo:color="#ff0000" fo:font-weight="bold" fo:font-style="italic"/></style:style>
        <style:style style:name="child" style:family="${family}" style:parent-style-name="base">${position === "reset" ? '<style:text-properties style:text-position="0% 100%"/>' : ""}</style:style>
        <style:style style:name="unused" style:family="text"><style:text-properties style:text-position="17% 71%"/></style:style>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row>
        <table:table-cell ${family === "table-cell" ? 'table:style-name="child"' : ""} office:value-type="string"><text:p>L<text:span ${family === "text" ? 'text:style-name="child"' : ""}>0a</text:span>Z</text:p></table:table-cell>
      </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
  });
}

for (const route of ["command", "async"] as const) for (const format of ["pdf", "xlsx"] as const) {
  for (const family of ["text", "table-cell"] as const) for (const position of ["-33% 58%", "33% 58%", "17% 71%", "0% 58%", "sub 58%", "super 71%", "0% 100%", "reset", "sub", "super"]) {
    it(`${route} ${format} handles inherited ${family} text-position ${position} without loss`, async () => {
      const input = fixture(position, family), saved = encode("existing destination"), destination = `/input.${format}`;
      const fs = createMemoryFuseFileSystem(), files = new Map([["/input.ods", input], [destination, saved]]);
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      const args = ["--headless", "--convert-to", format, "/input.ods"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      const output = route === "async" ? files.get(destination)! : await readFuseFile(fs, destination);
      const automatic = position === "sub" || position === "super";
      if (position === "0% 100%" || position === "reset" || automatic && format === "xlsx") {
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        if (format === "pdf") {
          const pdf = PdfDocument.load(output);
          assert.ok(pdf.extractText().includes("L0aZ"));
          const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
          const span = glyphs.find(g => g.unicode === "a")!;
          assert.deepEqual(span.color, { r: 1, g: 0, b: 0 });
          assert.ok(span.fontName?.includes("BoldItalic"));
          if (family === "text") assert.deepEqual(glyphs.find(g => g.unicode === "Z")!.color, { r: 0, g: 0, b: 0 });
        } else {
          const entries = readZipArchiveEntries(output), sheet = new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml"));
          assert.ok(sheet.includes("0a"));
          const styles = new TextDecoder().decode(entries.get("xl/styles.xml"));
          assert.ok((family === "text" ? sheet : styles).includes('rgb="FFFF0000"'));
          assert.ok((family === "text" ? sheet : styles).includes('val="14"'));
          if (automatic) assert.ok((family === "text" ? sheet : styles).includes(`vertAlign val="${position}script"`));
        }
      } else {
        assert.equal(result.exitCode, 1);
        const diagnostic = "stderr" in result ? result.stderr : stderr;
        assert.ok(diagnostic.includes(automatic ? "Unsupported ssconvert feature: PDF" : "text-position"), diagnostic);
        assert.deepEqual(output, saved);
      }
      assert.deepEqual(route === "async" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
    });
  }
}
