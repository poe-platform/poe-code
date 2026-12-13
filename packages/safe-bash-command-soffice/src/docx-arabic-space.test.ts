import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-arabic-space/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-arabic-space/${name}.docx`, import.meta.url)));
// Recorded from actual LibreOffice WASM, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// Full source packages preserve the style defaults and explicit bold resets.
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes), expected = reference[name];
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = glyphs.slice(0, -22), following = glyphs.slice(-22);
  const suffix = name.endsWith("removed") ? "" : name.endsWith("nospace") ? "After" : " After";
  const text = body.map((g, i) => `${i && g.baselineY !== body[i - 1]!.baselineY ? " " : ""}${g.unicode}`).join("");
  assert.equal(text, `Before ${"سلام ABC ".repeat(8)}سلام${suffix}`);
  assert.equal(following.map(g => g.unicode).join(""), "Second body paragraph.");
  assert.ok(Math.abs(body[0]!.baselineY - expected.firstBaseline) < 0.1, "first baseline");
  assert.ok(Math.abs(body.at(-1)!.baselineY - expected.secondBaseline) < 0.1, `second baseline ${body.at(-1)!.baselineY}, expected ${expected.secondBaseline}`);
  assert.ok(Math.abs(following[0]!.baselineY - expected.followingBaseline) < 0.25, `following baseline ${following[0]!.baselineY}, expected ${expected.followingBaseline}`);
  const arabic = body.filter(g => g.unicode !== " " && g.fontName.includes("DejaVu"));
  assert.equal(arabic.length, 27, "all nine Arabic words retain three shaped glyphs");
  const last = arabic.slice(-3).sort((a, b) => a.matrix[4] - b.matrix[4]);
  for (const [i, glyph] of last.entries()) {
    const target = expected.arabic[i]!;
    assert.ok(glyph.outline);
    assert.ok(glyph.unicode.includes(target.text));
    assert.equal(glyph.fontSize, 12);
    assert.ok(glyph.fontName.endsWith(target.font), glyph.fontName);
    assert.ok(Math.abs(glyph.advanceWidth - target.advance) < 0.025, "Arabic shaping advance");
    assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.6, "Arabic position");
  }
  if (expected.afterX !== null) {
    const after = body.slice(-5);
    assert.equal(after.map(g => g.unicode).join(""), "After");
    assert.ok(after.every(g => g.fontSize === 12 && g.fontName.endsWith("LiberationSans")));
    assert.ok(Math.abs(after[0]!.matrix[4] - expected.afterX) < 0.6, `After x=${after[0]!.matrix[4]}, expected ${expected.afterX}`);
  }
  if (expected.space) {
    const space = body.at(-6)!;
    assert.equal(space.unicode, " ");
    assert.ok(space.fontName.endsWith(expected.space.font), "space uses its own complex face");
    assert.equal(space.fontSize, expected.space.size);
    assert.ok(Math.abs(space.advanceWidth - expected.space.advance) < 0.025, "space advance");
    assert.ok(Math.abs(space.matrix[4] - expected.space.x) < 0.6, "space position");
  }
}

for (const route of ["command", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`cross-run Arabic space matches WASM: ${name} (${route})`, async () => {
  const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    appearance(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"), name);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const route of ["file", "async"] as const) test(`cross-run Arabic space survives the ${route} API`, async () => {
  const input = await fixture("direct-cs24"), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  try {
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    appearance(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"), "direct-cs24");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const previous of ["سلام", "Latin", "سلام Latin"])
for (const convert of [runSofficeCli, runSofficeCliSync]) test(`short cross-run space after ${previous} (${convert.name})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>
      <w:r><w:rPr><w:rFonts w:ascii="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:bCs/></w:rPr><w:t>${previous}</w:t></w:r>
      <w:r><w:rPr><w:rFonts w:ascii="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:szCs w:val="48"/><w:bCs w:val="0"/></w:rPr><w:t xml:space="preserve"> After</w:t></w:r>
    </w:p></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/input.docx", input]]), result = await convert(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1, "short equivalent does not wrap");
  assert.equal(glyphs.map(g => g.unicode).join(""), `${previous} After`);
  const space = glyphs.at(-6)!;
  assert.equal(space.fontSize, previous === "سلام" ? 24 : 12);
  assert.ok(space.fontName.endsWith(previous === "سلام" ? "DejaVuSans" : "LiberationSans"));
  assert.ok(Math.abs(space.advanceWidth - (previous === "سلام" ? 7.629 : 3.336)) < 0.025);
  assert.ok(glyphs.slice(-5).every(g => g.fontSize === 12 && g.fontName.endsWith("LiberationSans")));
  assert.deepEqual(files.get("/input.docx"), original);
});

test("buffered Arabic-space cancellation preserves source and previous output", async () => {
  const input = await fixture("direct-cs24"), saved = new TextEncoder().encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const controller = new AbortController(), stopped = new Error("cancel Arabic-space conversion");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(stopped);
  await assert.rejects(conversion, error => error === stopped);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", saved]]));
});

for (const failure of ["none", "output limit", "storage failure", "cancel storage", "cancel publication"] as const)
test(`cross-run space preserves bounded storage and atomic output: ${failure}`, async () => {
  const source = await fixture("direct-cs24");
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
  fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
  fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args);};
  fs.write = async (...args) => {
    if (scratch.has(args[1])) {
      assert.ok(args[3].length <= 16384, "bounded backing writes");
      if (failure === "storage failure") throw stopped;
      if (failure === "cancel storage") controller.abort(stopped);
    }
    return write(...args);
  };
  fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
    for await (const bytes of chunks) {
      largest = Math.max(largest, bytes.length);
      if (failure === "cancel publication") controller.abort(stopped);
      yield bytes;
    }
  })(), options);
  const run = () => runSofficeFileCli(args, {filesystem: fs, signal: controller.signal,
    limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
  try {
    if (failure === "none") {
      assert.equal((await run()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(run, failure === "output limit" ? /limit/i : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0); assert.equal(closed, created); assert.equal(scratch.size, 0);
    if (failure === "none") appearance(await readFuseFile(fs, "/input.pdf"), "direct-cs24");
    else assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
