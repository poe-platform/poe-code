import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, family: string) => `<a:r><a:rPr sz="1800" b="0"><a:latin typeface="${family}"/></a:rPr><a:t>${text}</a:t></a:r>`;
function deck(content: string) {
  return createStoredZipArchive({"ppt/slides/slide1.xml": encode(
    '<p:sld xmlns:p="p" xmlns:a="a"><p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p>'
    + content + '</a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame></p:sld>')});
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.pptx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pptx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
for (const route of ["command", "file"] as const) {
  for (const [fixture, font] of [["2x2", "Helvetica"], ["courier", "LiberationMono"]] as const)
    it(`preserves the supplied ${fixture} table's authored family (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/pptx-table-${fixture}.pptx`, import.meta.url)));
      const glyphs = await convert(input, route);
      assert.equal(glyphs.map(g => g.unicode).join(""), "Cell 11Cell 12Cell 21Cell 22");
      assert.ok(glyphs.every(g => g.fontName === font && g.fontSize === 18));
      if (font === "LiberationMono") {
        assert.ok(glyphs.every(g => Math.abs(g.advanceWidth - 10.8) < 0.01));
        for (let cell = 0; cell < 4; cell++) for (let index = cell * 7 + 1; index < cell * 7 + 7; index++)
          assert.ok(Math.abs(glyphs[index]!.matrix[4] - glyphs[index - 1]!.matrix[4] - 10.8) < 0.01);
      } else assert.ok(new Set(glyphs.map(g => g.advanceWidth)).size > 1);
    });

  it(`keeps monospace, sans and serif runs distinct within a table cell (${route})`, async () => {
    const glyphs = await convert(deck(run("Wi", "Courier New") + run("Wi", "Arial") + run("Wi", "Times New Roman") + run("Wi", "Courier New")), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "WiWiWiWi");
    assert.deepEqual(glyphs.map(g => g.fontName), ["LiberationMono", "LiberationMono", "Helvetica", "Helvetica", "Times-Roman", "Times-Roman", "LiberationMono", "LiberationMono"]);
    assert.ok(glyphs.every(g => g.fontSize === 18 && g.baselineY === glyphs[0]!.baselineY));
    assert.ok(Math.abs(glyphs[0]!.advanceWidth - glyphs[1]!.advanceWidth) < 0.01);
    assert.ok(Math.abs(glyphs[6]!.advanceWidth - glyphs[7]!.advanceWidth) < 0.01);
    assert.ok(glyphs[2]!.advanceWidth > glyphs[3]!.advanceWidth);
    assert.ok(glyphs[4]!.advanceWidth > glyphs[5]!.advanceWidth);
    for (let index = 1; index < glyphs.length; index++)
      assert.ok(Math.abs(glyphs[index]!.matrix[4] - glyphs[index - 1]!.matrix[4] - glyphs[index - 1]!.advanceWidth) < 0.01);
  });
}
for (const failure of ["budget", "cancel", "oversized-font"] as const)
  it(`leaves table source and existing output intact on ${failure}`, async () => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = deck(run("Wi", failure === "oversized-font" ? "X".repeat(1025) : "Courier New")), previous = encode("previous PDF");
    const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel") controller.abort(new Error("cancel table font conversion"));
      return backing.publish!(...args);
    }};
    try {
      await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const convert = () => runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, signal: controller.signal,
        limits: failure === "budget" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "oversized-font") assert.equal((await convert()).exitCode, 1); else await assert.rejects(convert());
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    } finally {await backing.destroy();}
  });
