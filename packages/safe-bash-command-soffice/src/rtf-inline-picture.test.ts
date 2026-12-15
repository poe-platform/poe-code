import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { RetainedRtfText } from "./retained-rtf.js";

const source = await readFile(new URL("./fixtures/rtf-import-image.rtf", import.meta.url), "utf8");
const inline = source.replace("Before\\par", "Before ").replace("}\\par After", "} After");
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.rtf"];

for (const route of ["command", "file", "async", "sync"] as const) {
  async function convert(text: string) {
    const input = new TextEncoder().encode(text), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const files = new Map([["/input.rtf", input]]);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(files.get("/input.rtf"), input);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  }

  for (const [name, text, width, height, baseline, top, content] of [
    ["80x40", inline, 80, 40, 112, 71.95, "Before  After"],
    ["20x10", inline.replace("\\picwgoal1600\\pichgoal800", "\\picwgoal400\\pichgoal200"), 20, 10, 83.25, 73.2, "Before  After"],
    ["trailing", inline.replace(" After", ""), 80, 40, 112, 71.95, "Before "]
  ] as const) {
    if ((route === "file" || route === "async") && name !== "80x40") continue;
    it(`keeps RTF ${name} picture in its authored text line (${route})`, async () => {
      const pdf = await convert(text), page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.equal(pdf.pageCount, 1);
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      // Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2.
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), content);
      for (const glyph of display.glyphs) assert.ok(Math.abs(page.height - glyph.baselineY - baseline) < 0.2, `baseline ${page.height - glyph.baselineY}`);
      assert.equal(image.matrix[0], width); assert.equal(image.matrix[3], height);
      assert.ok(Math.abs(image.matrix[4] - 110.7) < 0.2, `image x ${image.matrix[4]}`);
      assert.ok(Math.abs(page.height - image.matrix[5] - height - top) < 0.2, `image top ${page.height - image.matrix[5] - height}`);
      assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, index) => index % 4 !== 3)).digest("hex"), "0c1137f9b39d2e51597206946cd094e83843c54df16d058828a6e3112ced5df5");
    });
  }

  // File and async adapters keep the authored-image control above.
  if (route === "file" || route === "async") continue;

  for (const [size, ascent] of [[12, 11.25], [36, 33.8]] as const) for (const picture of [false, true]) {
    it(`matches following-line baselines at ${size}pt, image=${picture} (${route})`, async () => {
      const text = inline.replace("\\fs24", `\\fs${size * 2}`)
        .replace("Before ", "H ").replace(" After", "\\line H\\line H\\line H\\line H");
      const input = picture ? text : text.slice(0, text.indexOf("{\\pict")) + text.slice(text.indexOf("}\\line") + 1);
      const pdf = await convert(input), page = pdf.getPage(0);
      const glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "H");
      assert.equal(glyphs.length, 5);
      const first = picture ? 112 : 72 + ascent;
      for (const [index, glyph] of glyphs.entries()) {
        assert.ok(Math.abs(page.height - glyph.baselineY - (first + index * size * 1.15)) < 0.1,
          `line ${index}: ${page.height - glyph.baselineY}, expected ${first + index * size * 1.15}`);
      }
    });
  }

  for (const boundary of ["line", "par"]) for (const neighbor of ["before", "after"]) {
    it(`uses the largest neighboring font descent ${neighbor} the image before ${boundary} (${route})`, async () => {
      const text = inline.replace("Before ", neighbor === "before" ? "{\\fs72 H} " : "H ")
        .replace(" After", `${neighbor === "after" ? " {\\fs72 H}" : ""}\\${boundary} H`);
      const pdf = await convert(text), page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.ok(Math.abs(page.height - display.glyphs[0]!.baselineY - 112) < 0.1);
      assert.ok(Math.abs(page.height - display.glyphs.at(-1)!.baselineY - 130.85) < 0.1,
        `following baseline ${page.height - display.glyphs.at(-1)!.baselineY}`);
      assert.equal(display.images[0]!.matrix[3], 40);
    });
  }

  for (const spacing of ["", "\\sl480\\slmult1", "\\sl-600\\slmult0", "\\sl600\\slmult0"]) {
    it(`keeps small inline images within the authored line spacing ${spacing} (${route})`, async () => {
      const text = inline.replace("Before ", `${spacing}H `).replace(" After", "\\line H\\line H")
        .replace("\\picwgoal1600\\pichgoal800", "\\picwgoal400\\pichgoal200");
      const plain = text.slice(0, text.indexOf("{\\pict")) + text.slice(text.indexOf("}\\line") + 1);
      const imagePdf = await convert(text), plainPdf = await convert(plain);
      const baselines = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs
        .filter(glyph => glyph.unicode === "H").map(glyph => glyph.baselineY);
      assert.deepEqual(baselines(imagePdf), baselines(plainPdf));
    });
  }

  it(`wraps a large RTF picture and advances following lines without overlap (${route})`, async () => {
    const pdf = await convert(inline.replace("\\picwgoal1600\\pichgoal800", "\\picwgoal9000\\pichgoal2400"));
    const display = pdf.getPage(0).evaluateDisplayList(), image = display.images[0]!;
    // RTF keeps the authored spaces even when the picture forces line wrapping.
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before  After");
    assert.equal(image.matrix[4], 72); assert.equal(image.matrix[0], 450); assert.equal(image.matrix[3], 120);
    const text = display.glyphs.filter(glyph => glyph.unicode.trim());
    assert.ok(text[0]!.baselineY > image.matrix[5] + image.matrix[3]);
    assert.ok(text[6]!.baselineY + 12 < image.matrix[5]);
  });

  it(`reserves the tall inline image height before the next paragraph (${route})`, async () => {
    const pdf = await convert(inline.replace(" After\\par", " After\\par Below\\par"));
    const display = pdf.getPage(0).evaluateDisplayList(), image = display.images[0]!;
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before  AfterBelow");
    assert.ok(display.glyphs.at(-1)!.baselineY + 12 < image.matrix[5]);
  });
}

it("retains inline image positions across text-page eviction and multiple inputs", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = new RetainedRtfText(storage, signal), prefix = "a".repeat(4094) + " ";
  const bytes = new TextEncoder().encode(inline.replace("Before ", prefix));
  try {
    const snapshots = [];
    for (let index = 0; index < 2; index++) snapshots.push(await text.retain(await storage.append(bytes), bytes.length, true));
    for (const snapshot of snapshots) {
      assert.equal(snapshot.count, 1);
      assert.equal(await text.image(snapshot, 0), undefined);
      let value = "";
      const decoder = new TextDecoder();
      for await (const chunk of text.streamBlock(snapshot, 0)) value += decoder.decode(chunk, {stream: true});
      value += decoder.decode();
      assert.equal(value, prefix + "\ufffc After");
      const styles = [];
      for await (const style of text.styles(snapshot, 0)) styles.push(style);
      const pictures = styles.filter(style => style.image);
      assert.equal(pictures.length, 1);
      assert.equal(pictures[0]!.start, 4095); assert.equal(pictures[0]!.length, 3);
      assert.deepEqual(await storage.read(pictures[0]!.image!.position, 8), Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
    }
  } finally { await storage.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const failure of ["output limit", "cancel parsing", "cancel publication"] as const) it(`keeps inline picture source and stale output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel inline conversion");
  const input = new TextEncoder().encode(inline), previous = new TextEncoder().encode("existing PDF");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  await assert.rejects(runSofficeFileCli(args, {
    filesystem: {...fs, async publish(...values) {controller.abort(reason); return fs.publish!(...values);}},
    inputBudget: {check() {if (failure === "cancel parsing") setTimeout(() => controller.abort(reason), 0);}},
    signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => failure === "output limit" ? error instanceof Error && error.message === "Output byte limit exceeded" : error === reason);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
});
