import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

for (const placement of ["cell", "group", "sheet", "unplaced"]) {
  for (const route of ["async", "command"]) for (const existing of [false, true]) {
    it(`${route} handles ${placement} ODS buttons without losing content (existing=${existing})`, async () => {
      const control = '<draw:control draw:control="control2" svg:x="0.2in" svg:y="0.35in" svg:width="1.0067in" svg:height="0.2437in"/>';
      const input = createStoredZipArchive({
        mimetype: new TextEncoder().encode("application/vnd.oasis.opendocument.spreadsheet"),
        "content.xml": new TextEncoder().encode(`<office:document-content
          xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
          xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
          xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
          xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
          xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"
          xmlns:form="urn:oasis:names:tc:opendocument:xmlns:form:1.0">
          <office:body><office:spreadsheet><table:table table:name="Probe">
            <office:forms><form:form form:name="Form"><form:button form:id="control2" form:label="B-W Net" form:printable="true"/></form:form></office:forms>
            ${placement === "sheet" ? `<table:shapes>${control}</table:shapes>` : ""}
            <table:table-row><table:table-cell office:value-type="string"><text:p>Cell data</text:p>
              ${placement === "cell" ? control : placement === "group" ? `<draw:g>${control}</draw:g>` : ""}
            </table:table-cell></table:table-row>
          </table:table></office:spreadsheet></office:body></office:document-content>`)
      });
      const previous = new TextEncoder().encode("existing PDF");
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      if (existing) {
        files.set("/out/input.pdf", previous);
        await mkdirFusePath(fs, "/out", { recursive: true });
        await writeFuseFile(fs, "/out/input.pdf", previous);
      }
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      const diagnostic = "stderr" in result ? result.stderr : stderr;
      if (placement === "unplaced") {
        assert.equal(result.exitCode, 0, diagnostic);
        const output = route === "async" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
        assert.ok(PdfDocument.load(output).extractText().includes("Cell data"));
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.match(diagnostic, /Unsupported ODS worksheet control.*Probe.*PDF export would lose controls or captions/);
        if (existing) {
          assert.deepEqual(files.get("/out/input.pdf"), previous);
          assert.deepEqual(await readFuseFile(fs, "/out/input.pdf"), previous);
        } else {
          assert.equal(files.has("/out/input.pdf"), false);
          await assert.rejects(readFuseFile(fs, "/out/input.pdf"));
        }
      }
      assert.deepEqual(files.get("/input.ods"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
    });
  }
}
