import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const fixture = new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-numpages.docx", import.meta.url)));
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
function source(pages: number, complex: boolean) {
  const field = complex ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> NUMPAGES </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run("99") + '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : `<w:fldSimple w:instr="NUMPAGES">${run("99")}</w:fldSimple>`;
  return createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({length: pages}, () => `<w:p>${run("Value: ")}${field}${run(" end")}</w:p>`).join('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')}</w:body></w:document>`)});
}

// LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) reopens
// the reported fixture with 2 on both pages and a three-page control with 3 on all pages.
// Re-exported DOCX retains each NUMPAGES instruction; no stale 99 or layout placeholder.
for (const [name, input, pages] of [["reported fixture", fixture, 2], ["three-page simple", source(3, false), 3], ["three-page complex", source(3, true), 3]] as const) {
  for (const mode of ["convert", "output limit", "cancel publication"]) it(`retains live NUMPAGES fields: ${name}, ${mode}`, async () => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), original = input.slice(), previous = encoder.encode("previous output");
    const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel publication") controller.abort();
      return backing.publish!(...args);
    }};
    try {
      await writeFuseFile(fs, "/input.docx", input);
      await writeFuseFile(fs, "/input.rtf", previous);
      const command = createSofficeCommand(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {});
      let diagnostic = "";
      const result = command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.docx"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decoder.decode(bytes);}}
      });
      if (mode === "convert") {
        assert.equal((await result).exitCode, 0, diagnostic);
        const rtf = decoder.decode(await readFuseFile(fs, "/input.rtf"));
        assert.equal(rtf.split("{\\field{\\*\\fldinst NUMPAGES}{\\fldrslt }}").length - 1, pages, rtf);
        assert.equal(rtf.split("\\page\n").length - 1, pages - 1, rtf);
        assert.equal(rtf.split("Value:").length - 1, pages);
        assert.ok(!rtf.includes("99"), rtf);
      } else {
        if (mode === "cancel publication") await assert.rejects(async () => result);
        else {
          assert.notEqual((await result).exitCode, 0);
          assert.ok(diagnostic.includes("outputBytes limit exceeded"), diagnostic);
        }
        assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally {await backing.destroy();}
  });
}
