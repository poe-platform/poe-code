import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/odt-sync-page-break/recorded.json" with {type: "json"};

for (const route of ["sync", "command"] as const) {
  for (const entry of recorded.cases) {
    test(`ODT automatic paragraph page breaks match recorded WASM: ${entry.name} (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-sync-page-break/${entry.name}.odt`, import.meta.url)));
      assert.equal(createHash("sha256").update(input).digest("hex"), entry.sha256);
      const original = input.slice();
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"];
      let output: Uint8Array;
      if (route === "sync") {
        const files = new Map([["/input.odt", input]]);
        const result = runSofficeCliSync(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
        assert.deepEqual(files.get("/input.odt"), original);
        output = files.get("/output/input.pdf")!;
      } else {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/input.odt", input);
          let diagnostic = "";
          const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
            stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
          assert.equal(result.exitCode, 0, diagnostic);
          assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
          output = await readFuseFile(fs, "/output/input.pdf");
        } finally {await fs.destroy();}
      }
      assert.deepEqual(input, original);
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, entry.pages.length);
      assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), entry.pages);
    });
  }
}

test("synchronous ODT breaks inherit, reset, and avoid blank boundary pages", () => {
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
  const style = (name: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${properties}/></style:style>`;
  const encode = (text: string) => new TextEncoder().encode(text);
  for (const defaults of [false, true]) {
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Child", "", defaults ? "" : "Parent")}${style("Reset", 'fo:break-before="auto"', "Child")}</office:automatic-styles><office:body><office:text><text:p text:style-name="Child">First</text:p><text:h text:style-name="Child">Second</text:h><text:p text:style-name="Reset">Same page</text:p><text:p text:style-name="Child"/></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${defaults ? '<style:default-style style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:default-style>' : style("Parent", 'fo:break-before="page"')}</office:styles></office:document-styles>`)
    });
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 3);
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), [["First"], ["Second", "Same page"], []]);
  }
});
