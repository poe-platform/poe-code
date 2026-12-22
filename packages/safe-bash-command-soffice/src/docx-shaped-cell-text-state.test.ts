import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {CosByteLexer, dictGet, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";

// Complete OPC companions recorded with LibreOffice WASM 24.8.8 (Matbee 2.7.2).
// The original exact-row fixtures and their raster assertions remain separate.
for (const sync of [false, true]) for (const height of [0, 40, 200]) for (const kind of ["text", "empty"])
it(`balances shaped cell text objects (${height} twips, ${kind}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-shaped-cell-text-state/row-${height}-${kind}-valid.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const streams = [pdf.getPage(0).getRawContentStream()];
    for (const {value} of pdf.cos.objects.values()) {
      if (value.kind !== "stream") continue;
      const subtype = dictGet(value.dict, "Subtype");
      if (subtype?.kind === "name" && subtype.decoded === "Form") streams.push(pdf.cos.decodeStream(value));
    }
    for (const bytes of streams) {
      const lexer = new CosByteLexer(bytes);
      let inText = false;
      for (let token = lexer.nextToken(); token; token = lexer.nextToken()) {
        if (token.kind !== "keyword") continue;
        if (token.value === "BT") {assert.equal(inText, false, "no nested text object"); inText = true;}
        if (token.value === "ET") {assert.equal(inText, true, "no unmatched text end"); inText = false;}
        if (["m", "l", "c", "v", "y", "h", "re", "W", "W*", "n", "S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "Do"].includes(token.value))
          assert.equal(inText, false, `${token.value} outside text objects`);
      }
      assert.equal(inText, false, "text object closes within its content stream");
    }
  } finally {await fs.destroy();}
});
