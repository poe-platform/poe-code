import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ods = createStoredZipArchive({
  mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
  "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="498"><table:table-cell/></table:table-row><table:table-row><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
});
const inputs = { ods, xlsx: new Uint8Array(readFileSync(new URL("./fixtures/numbers-small.xlsx", import.meta.url))), xls: new Uint8Array(readFileSync(new URL("./fixtures/numeric-general.xls", import.meta.url))), csv: encode("value\n1\n") };
const saved = encode("existing PDF");

for (const route of ["map", "sync", "file", "command"]) {
  it(`rejects SinglePageSheets without publishing output (${route})`, async () => {
    for (const [extension, input] of Object.entries(inputs)) {
      for (const existing of [false, true]) {
        const path = `/input.${extension}`, files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
        if (existing) files.set("/input.pdf", saved);
        for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
        const args = ["--headless", "--convert-to", 'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}', path];
        let stderr = "";
        const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
        const result = route === "map" ? await runSofficeCli(args, files)
          : route === "sync" ? runSofficeCliSync(args, files)
          : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
          : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
        assert.equal(result.exitCode, 1, `${extension}: ${route}`);
        assert.match("stderr" in result ? result.stderr : stderr, /SinglePageSheets.*not supported/);
        assert.deepEqual(files.get(path), input);
        assert.deepEqual(await readFuseFile(fs, path), input);
        assert.deepEqual(files.get("/input.pdf"), existing ? saved : undefined);
        assert.equal((await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name) === "input.pdf"), existing);
        if (existing) assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
      }
    }
  });
}

it("keeps ordinary spreadsheet pagination for false, bare boolean and invalid FilterData", async () => {
  for (const filter of [undefined, '{"SinglePageSheets":{"type":"boolean","value":"false"}}', '{"SinglePageSheets":true}', '{invalid']) {
    const files = new Map([["/input.ods", ods]]);
    const result = await runSofficeCli(["--convert-to", filter ? `pdf:calc_pdf_Export:${filter}` : "pdf", "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(PdfDocument.load(files.get("/input.pdf")!).pageCount > 1);
  }
});
