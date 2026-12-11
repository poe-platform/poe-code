import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/pptx-cjk.pptx", import.meta.url)));
const paragraphs = ["Chinese 中文", "第二 paragraph 中文 end"];
function deck(wrap: string) {
  return createStoredZipArchive({"ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:sp><p:spPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="5080000" cy="2540000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr wrap="${wrap}"/>${paragraphs.map(text => `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp></p:sld>`)});
}
for (const [name, input, expected] of [["supplied", fixture, [paragraphs[0]!]], ["wrapped", deck("square"), paragraphs], ["unwrapped", deck("none"), paragraphs]] as const)
test(`PPTX ${name} preserves mixed Latin/CJK text and drawable glyphs`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let errors = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.pptx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, errors);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    for (const text of expected) assert.ok(pdf.extractText().includes(text), pdf.extractText());
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    for (const character of "中文") {
      const glyph = glyphs.find(glyph => glyph.unicode === character);
      assert.ok(glyph, `missing ${character}`);
      assert.ok(glyph.outline && glyph.outline.segments.length > 0, `missing painted outline for ${character}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel"] as const) test(`CJK slide ${mode} preserves source and existing output`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.pptx", fixture);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (mode === "cancel") controller.abort(new Error("cancel CJK slide"));
    await assert.rejects(async () => createSofficeCommand({limits: mode === "budget" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.pptx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), fixture);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
