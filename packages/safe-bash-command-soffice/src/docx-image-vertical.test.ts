import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-image-vertical/wasm.json" with {type: "json"};

// Fresh actual Matbee LibreOffice WASM 2.7.2, LibreOfficeDev 24.8.8.0.0.
// Plain/mirror retain the original paired inputs. The other Word inputs vary
// font, height, page/inline margins, paragraph spacing, and picture portions.
// Writer itrform2.cxx aligns FlyCnt portions at line top + line ascent;
// porfly.cxx SetBase measures their relative positions from that baseline.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.1, `${actual} vs ${expected}`);
for (const mode of ["sync", "command", "async", "file"] as const) for (const reference of references) {
  if ((mode === "async" || mode === "file") && reference.name !== "plain" && reference.name !== "mirror") continue;
  it(`places inline pictures in the shared line frame (${reference.name}, ${mode})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-image-vertical/${reference.name}.docx`, import.meta.url)));
    const original = input.slice(), parts = readZipArchiveEntries(input);
    const source = decodePngImage(parts.get("word/media/image.png")!);
    const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.docx", input);
      let stderr = "";
      const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(files.get("/doc.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
      const pdf = PdfDocument.load(mode === "sync" || mode === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, reference.pages);
      const page = pdf.getPage(0), {images, glyphs} = page.evaluateDisplayList();
      assert.equal(images.length, reference.images.length);
      for (const [index, image] of images.entries()) {
        const expected = reference.images[index]!, mirror = reference.name === "mirror";
        assert.deepEqual([image.width, image.height], [80, 40]);
        assert.deepEqual(image.decodedRgba, source.data);
        assert.deepEqual(image.matrix.slice(0, 4), [mirror ? -expected.matrix[0]! : expected.matrix[0]!, 0, 0, expected.matrix[3]]);
        close(image.matrix[4]! - (mirror ? expected.matrix[0]! : 0), expected.matrix[4]!);
        close(page.height - image.matrix[5]! - image.matrix[3]!, expected.matrix[5]!);
        if (reference.name !== "anchored") assert.ok(glyphs.at(-1)!.baselineY < image.matrix[5]!, "After must not overlap a picture");
      }
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), reference.text.map(span => span.text).join(""));
      let offset = 0;
      for (const span of reference.text) {
        const run = glyphs.slice(offset, offset + span.text.length); offset += span.text.length;
        close(run[0]!.matrix[4]!, span.x);
        for (const glyph of run) {
          // Preserve existing text flow in two controls with independent residuals:
          // short pictures omit the font-height floor; anchor-only paragraphs
          // omit their empty text line. Both renderers already agree on these.
          const baseline = span.text === "After" && reference.name === "height12" ? 108.15
            : span.text === "After" && reference.name === "anchored" ? 96.15 : span.y;
          close(page.height - glyph.baselineY, baseline);
          assert.equal(glyph.fontSize, span.size);
          assert.ok(glyph.fontName?.endsWith(span.font === "Carlito" ? "Carlito-Regular" : span.font), `${glyph.fontName} vs ${span.font}`);
        }
      }
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "sync" || mode === "async" ? ["doc.docx"] : ["doc.docx", "doc.pdf"]);
    } finally {await fs.destroy();}
  });
}

for (const failure of ["none", "input limit", "output limit", "storage failure", "cancel storage", "cancel publication"] as const)
  it(`keeps inline picture IO bounded and publication atomic (${failure})`, async () => {
    const source = new Uint8Array(readFileSync(new URL("./fixtures/docx-image-vertical/plain.docx", import.meta.url)));
    // Exceed the retained cache so the test observes actual backing storage IO.
    const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
    const fs = createMemoryFuseFileSystem(), saved = Uint8Array.of(1, 2, 3), controller = new AbortController(), stopped = new Error(failure);
    try {
      await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
      const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
      const create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
      fs.createAnonymous = async (...parameters) => {const entry = await create(...parameters); scratch.add(entry.fh); created++; return entry;};
      fs.release = async (...parameters) => {if (scratch.delete(parameters[1])) closed++; return release(...parameters);};
      fs.read = async (...parameters) => {assert.ok(parameters[3] <= 16384); return read(...parameters);};
      fs.write = async (...parameters) => {
        if (scratch.has(parameters[1])) {
          assert.ok(parameters[3].length <= 16384);
          if (++writes === 8) {
            if (failure === "storage failure") throw stopped;
            if (failure === "cancel storage") controller.abort(stopped);
          }
        }
        return write(...parameters);
      };
      fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {
          largest = Math.max(largest, bytes.length);
          if (failure === "cancel publication") controller.abort(stopped);
          yield bytes;
        }
      })(), options);
      const conversion = runSofficeFileCli(args, {filesystem: fs, signal: controller.signal,
        limits: failure === "input limit" ? {maxInputBytes: 1000} : failure === "output limit" ? {maxOutputBytes: 1000} : {},
        stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "none") {
        assert.equal((await conversion).exitCode, 0);
        assert.ok(largest > 0 && largest <= 16384);
      } else await assert.rejects(conversion, failure === "input limit" || failure === "output limit" ? /limit/i : (error: unknown) => error === stopped);
      fs.read = read;
      if (failure === "input limit") assert.equal(created, 0);
      else assert.ok(created > 0);
      assert.equal(closed, created);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
      if (failure === "none") {
        const page = PdfDocument.load(await readFuseFile(fs, "/doc.pdf")).getPage(0);
        close(page.height - page.evaluateDisplayList().images[0]!.matrix[5]! - 72, 85.4);
      } else assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    } finally {await fs.destroy();}
  });

it("cancels async picture conversion without changing the source or previous output", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-image-vertical/plain.docx", import.meta.url)));
  const saved = Uint8Array.of(1, 2, 3), files = new Map([["/doc.docx", input], ["/doc.pdf", saved]]);
  const controller = new AbortController(), stopped = new Error("cancel picture conversion");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(stopped);
  await assert.rejects(conversion, error => error === stopped);
  assert.deepEqual(files, new Map([["/doc.docx", input], ["/doc.pdf", saved]]));
});
