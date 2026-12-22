import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-wrapped-link-bounds/reference.json" with {type: "json"};

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8 continuation right edges.
// The other three edges and partial final lines retain baseline geometry.
for (const route of ["command", "sync"] as const) for (const expected of reference)
it(`extends only continued DOCX link right edges (${expected.id}, ${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-wrapped-link-bounds/${expected.id}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, expected.baseline[route].length);
    for (let page = 0; page < pdf.pageCount; page++) {
      const links = [...pdf.getPage(page).evaluateDisplayList().annotations].sort((a, b) => b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
      const baseline = expected.baseline[route][page]!;
      assert.equal(links.length, baseline.length);
      for (const [index, link] of links.entries()) {
        assert.equal(link.uri, baseline[index]!.uri);
        for (const [edge, value] of link.rect.entries()) {
          const wanted = page === 0 && edge === 2 && expected.continued.includes(index) ? expected.right : baseline[index]!.rect[edge]!;
          assert.ok(Math.abs(value - wanted) < 0.001, `page ${page}, annotation ${index}, edge ${edge}: ${value} vs ${wanted}`);
        }
      }
    }
  } finally {await fs.destroy();}
});
