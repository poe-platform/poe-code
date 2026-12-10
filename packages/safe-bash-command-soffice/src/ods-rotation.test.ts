import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

for (const format of ["pdf", "xlsx"]) it(`preserves ODS quarter-turns through ${format} conversion in both APIs`, async () => {
  let negativeQuarterTurn: Uint8Array | undefined;
  for (const rotation of [-90, 270, 0, 90]) {
    const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
      xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="80pt" style:use-optimal-row-height="true"/></style:style>
        <style:style style:name="cell" style:family="table-cell"><style:table-cell-properties style:rotation-angle="${rotation}" fo:background-color="#ffcc00"/><style:text-properties fo:font-weight="bold"/></style:style>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1">
        <table:table-row table:style-name="row"><table:table-cell table:style-name="cell" office:value-type="string"><text:p>Test5</text:p></table:table-cell></table:table-row>
      </table:table></office:spreadsheet></office:body></office:document-content>`) });
    const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    for (const route of ["async", "command"]) {
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "async" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
      assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
        format === "xlsx" ? readZipArchiveEntries(files.get(`/out/input.${format}`)!) : files.get(`/out/input.${format}`));
      assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
      if (rotation === -90) negativeQuarterTurn = output;
      if (rotation === 270) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
        format === "xlsx" ? readZipArchiveEntries(negativeQuarterTurn!) : negativeQuarterTurn);
      if (format === "pdf") {
        const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
        const first = glyphs.find(glyph => glyph.unicode === "T")!, last = glyphs.find(glyph => glyph.unicode === "5")!;
        assert.ok(first && last);
        if (rotation === -90 || rotation === 270) assert.ok(first.baselineY > last.baselineY, "text runs downward");
        if (rotation === 90) assert.ok(first.baselineY < last.baselineY, "text runs upward");
        if (rotation === 0) assert.equal(first.baselineY, last.baselineY);
      } else {
        const entries = readZipArchiveEntries(output);
        const styles = parseXml(new TextDecoder().decode(entries.get("xl/styles.xml")!));
        const xfs = styles.children.find(node => node.localName === "cellXfs")!.children;
        assert.ok(xfs.some(xf => xf.children.some(node => node.localName === "alignment" && node.attributes.some(
          attr => attr.localName === "textRotation" && attr.value === String(rotation === 270 || rotation === -90 ? 180 : rotation)
        ))));
      }
    }
  }
});
