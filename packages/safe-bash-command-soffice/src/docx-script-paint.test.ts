import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {dictGet, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-script-paint/reference.json" with {type: "json"};

import fitMeasurements from "./fixtures/docx-body-script-fit/metrics.json" with {type: "json"};

const source = await readFile(new URL("./fixtures/docx-script-paint/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  const xml = new TextDecoder().decode(entries.get("word/document.xml"))
    .replaceAll('="Arial"', `="${sample.family}"`)
    .replace('<w:sz w:val="24"/>', `<w:sz w:val="${sample.mode === "direct7" ? 14 : 24}"/>${sample.shadow ? "<w:shadow/>" : ""}`)
    .replace('<w:vertAlign w:val="superscript"/>', sample.mode === "super" || sample.mode === "sub" ? `<w:vertAlign w:val="${sample.mode === "super" ? "superscript" : "subscript"}"/>` : "");
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM positions, including
// Identity-H and WinAnsi glyphs. Direct-size controls do not use script layout.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of reference)
if (route === "command" || route === "sync" || sample.family === "Courier New" && sample.mode === "sub" && sample.shadow)
it(`quantizes automatic-script paint: ${sample.family} ${sample.mode} shadow=${sample.shadow} (${route})`, async () => {
  const input = fixture(sample), original = input.slice(), files = new Map([["/input.docx", input]]);
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const encoding = sample.family === "Courier New" ? "WinAnsiEncoding" : "Identity-H";
    assert.ok([...pdf.cos.objects.values()].some(({value}) => {
      const entry = value.kind === "dict" ? dictGet(value, "Encoding") : undefined;
      return entry?.kind === "name" && entry.decoded === encoding;
    }), encoding);
    const page = pdf.getPage(0), paint = page.evaluateDisplayList();
    assert.equal(page.extractText().trim(), "Mix Ab12", "single authored semantic copy");
    assert.equal(paint.paths.length, 0);
    const foreground = paint.glyphs.filter(g => g.actualText !== "");
    assert.equal(foreground.length, sample.glyphs.length);
    for (const [index, glyph] of foreground.entries()) {
      const [text, size, x, y] = sample.glyphs[index]!;
      assert.equal(glyph.unicode, text);
      assert.equal(glyph.fontSize, size);
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.0001);
    }
    if (sample.shadow && (sample.mode === "super" || sample.mode === "sub")) {
      for (const word of ["Mix", "Ab12"]) {
        const lastShadow = paint.glyphs.findIndex(g => g.actualText === "" && g.unicode === word.at(-1));
        const firstForeground = paint.glyphs.findIndex(g => g.actualText !== "" && g.unicode === word[0]);
        assert.ok(lastShadow < firstForeground, "complete the word's shadow before its foreground");
      }
    }
    const shadow = paint.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
    assert.equal(shadow.length, sample.shadow ? 7 : 0);
    for (const [index, glyph] of shadow.entries()) {
      const original = foreground.filter(g => g.unicode !== " ")[index]!;
      const offset = shadow[0]!.matrix[4] - foreground[0]!.matrix[4];
      assert.equal(glyph.unicode, original.unicode);
      assert.equal(glyph.fontName, original.fontName);
      assert.equal(glyph.fontSize, original.fontSize);
      assert.ok(Math.abs(glyph.matrix[4] - original.matrix[4] - offset) < 0.0001);
      assert.ok(glyph.baselineY < original.baselineY);
    }
  } finally {await fs.destroy(); await backing.destroy();}
});

// A second authored size exercises a different layout/paint-size ratio. Compare
// the script itself independently of the preceding ordinary formatting portion.
for (const route of ["async", "sync"] as const)
for (const sample of fitMeasurements.filter(sample => sample.name.startsWith("times-16-") && sample.name.endsWith("-long")))
it(`quantizes 16pt automatic-script paint: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-script-fit/${sample.name}.docx`, import.meta.url)));
  const files = new Map([["/input.docx", input]]);
  const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  const start = sample.text.indexOf("HiWi"), first = glyphs[start]!;
  for (let index = start; index < start + 4; index++) {
    const glyph = glyphs[index]!, expected = sample.glyphs[index]!;
    assert.equal(glyph.fontSize, 9.3);
    assert.ok(Math.abs(glyph.matrix[4] - first.matrix[4] - (expected[0]! - sample.glyphs[start]![0]!)) < 0.0002);
  }
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`keeps script-shadow storage bounded and output atomic on ${failure}`, async t => {
  const input = fixture(reference.find(sample => sample.family === "Arial" && sample.mode === "sub" && sample.shadow)!);
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const controller = new AbortController(), write = PagedStorage.prototype.write, read = PagedStorage.prototype.read;
  let injected = false, largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length);
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("/Artifact << /ActualText <> >>")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("script shadow storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "limit" ? {maxOutputBytes: 1} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy(); await backing.destroy();}
});
