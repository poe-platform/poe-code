import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-body-gap-grid/reference.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync", failure?: "output limit" | "cancellation" | "cancel publication") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    if (failure === "cancellation") controller.abort();
    const read = fs.read.bind(fs), publish = fs.publish!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded retained reads"); return read(...args);};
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
    fs.read = read;
    if (failure === "cancel publication" || !failure && mode === "command") assert.ok(published);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await fs.destroy(); await backing.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No reference runtime in tests.
// Single and equivalent-split runs share the recorded layout portion positions.
for (const mode of ["command", "sync"] as const)
for (const [name, expected] of Object.entries(reference))
for (const split of name.includes("-auto-") ? [false, true] : [false])
it(`${mode} keeps body gap layout cumulative: ${name}${split ? " split every character" : ""}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-gap-grid/${name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  // Split the first fixture run at every character, including both space edges
  // and word interiors. All original properties and other package parts survive.
  let source: Uint8Array = input;
  if (split) {
    const parts = readZipArchiveEntries(input);
    const xml = new TextDecoder().decode(parts.get("word/document.xml"));
    const runStart = xml.indexOf("<w:r>"), textStart = xml.indexOf(">", xml.indexOf("<w:t ", runStart)) + 1;
    const textEnd = xml.indexOf("</w:t>", textStart), prefix = xml.slice(runStart, textStart);
    assert.ok(runStart >= 0 && textStart > runStart && textEnd > textStart);
    parts.set("word/document.xml", new TextEncoder().encode(xml.slice(0, textStart)
      + [...xml.slice(textStart, textEnd)].join("</w:t></w:r>" + prefix) + xml.slice(textEnd)));
    source = createStoredZipArchive(Object.fromEntries(parts));
  }
  const pdf = (await convert(source, mode))!;
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, expected.lines.length);
  baselines.forEach((baseline, index) => {
    assert.ok(Math.abs(792 - baseline - Number(expected.lines[index]![1])) < 0.001, `line ${index} baseline`);
    assert.equal(glyphs.filter(g => g.baselineY === baseline).map(g => g.unicode).join(""), expected.lines[index]![0]);
  });
  for (const glyph of glyphs) {
    assert.equal(glyph.fontName, expected.glyphs[0]![3]);
    assert.equal(glyph.fontSize, 12);
    for (const [channel, value] of [[glyph.color.r, 0x34], [glyph.color.g, 0x66], [glyph.color.b, 0xa3]])
      assert.ok(Math.abs(channel! - value! / 255) < 0.001);
  }
  const line = glyphs.filter(g => g.baselineY === baselines[0]);
  assert.equal(line.length, expected.glyphs.length);
  line.forEach((glyph, index) => {
    const [text, x] = expected.glyphs[index]!;
    assert.equal(glyph.unicode, text);
    assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.001, `glyph ${index} X: ${glyph.matrix[4]} vs ${x}`);
  });
});

for (const failure of ["output limit", "cancellation", "cancel publication"] as const)
it(`keeps proportional body gap output atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-body-gap-grid/Times-New-Roman-varied-split-hard-both.docx", import.meta.url)));
  await convert(input, "command", failure);
});
