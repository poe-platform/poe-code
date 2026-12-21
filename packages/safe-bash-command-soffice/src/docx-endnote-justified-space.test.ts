import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import endnotes from "./fixtures/docx-endnote-justified-space/reference.json" with {type: "json"};
import footnotes from "./fixtures/docx-footnote-justified-space/reference.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync", failure?: "output limit" | "cancellation" | "cancel publication") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    if (failure === "cancellation") controller.abort();
    const publish = fs.publish!;
    let published = false;
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384, "bounded publication chunks");
        published = true;
        if (failure === "cancel publication") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const execute = async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure) await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    }
    if (failure === "cancel publication" || !failure && mode === "command") assert.ok(published);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await fs.destroy(); await backing.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 output. Check the blue text's
// cumulative glyph origins, including stretched spaces, independently of the
// separate black note label. Correct-budget widths exclude the 192.1pt boundary.
// Width 270 and paired left alignments are controls.
for (const [story, reference] of [["endnote", endnotes], ["footnote", footnotes]] as const)
for (const mode of ["command", "sync"] as const)
for (const [name, expected] of Object.entries(reference))
it(`${mode} keeps justified ${story} gaps cumulative: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-${story}-justified-space/${name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const pdf = (await convert(input, mode))!;
  assert.equal(pdf.pageCount, 1);
  const blue = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => Math.abs(g.color.b - 0xa3 / 255) < 0.001);
  assert.equal(blue.slice(-4).map(g => g.unicode).join(""), "Tail");
  assert.ok(blue.at(-1)!.baselineY < blue[0]!.baselineY, "hard break preserves the tail line");
  const glyphs = blue.slice(0, -4);
  assert.equal(glyphs.length, expected.glyphs.length);
  const visibleError = Math.max(...glyphs.map((glyph, index) => glyph.unicode.trim()
    ? Math.abs(glyph.matrix[4] - Number(expected.glyphs[index]![1])) : 0));
  assert.ok(visibleError < 0.001, `visible glyph X error: ${visibleError}pt`);
  glyphs.forEach((glyph, index) => {
    const [text, x, top, font, size] = expected.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], [text, font, size]);
    for (const [channel, value] of [[glyph.color.r, 0x34], [glyph.color.g, 0x66], [glyph.color.b, 0xa3]])
      assert.ok(Math.abs(channel! - value! / 255) < 0.001);
    assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.001, `glyph ${index} X: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(top)) < 0.001, `glyph ${index} baseline`);
  });
});

for (const story of ["endnote", "footnote"] as const)
for (const failure of ["output limit", "cancellation", "cancel publication"] as const)
it(`keeps justified ${story} output atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-${story}-justified-space/${story}-both-w360.docx`, import.meta.url)));
  await convert(input, "command", failure);
});
