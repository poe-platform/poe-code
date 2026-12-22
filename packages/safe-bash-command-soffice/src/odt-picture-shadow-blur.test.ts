import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-picture-shadow-blur/reference.json" with {type: "json"};

async function convert(input: Uint8Array, sync = false) {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  if (sync) {
    const files = new Map([["/input.odt", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return PdfDocument.load(files.get("/input.pdf")!).getPage(0);
  }
  const backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    assert.deepEqual(input, original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(backing, "/input.pdf")).getPage(0);
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`renders recorded picture shadow blur: ${expected.file}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-shadow-blur/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const page = await convert(input), display = page.evaluateDisplayList();
  const baseline = (await convert(new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-shadow-blur/${expected.file.split("-")[0]}-baseline.odt`, import.meta.url))))).evaluateDisplayList();
  assert.equal(display.images.length, 2, "blurred shadow behind the original picture");
  const [shadow, picture] = display.images;
  assert.deepEqual([picture!.width, picture!.height], [24, 12]);
  assert.deepEqual(picture!.matrix, baseline.images[0]!.matrix, "picture layout stays fixed");
  assert.deepEqual(picture!.decodedRgba, baseline.images[0]!.decodedRgba, "source media stays intact");
  assert.deepEqual(display.glyphs, baseline.glyphs, "text layout stays fixed");
  assert.deepEqual(shadow!.matrix.slice(0, 4), expected.matrix.slice(0, 4));
  assert.ok(Math.abs(shadow!.matrix[4]! - picture!.matrix[4]! - (3 - expected.radius)) < 0.001);
  assert.ok(Math.abs(shadow!.matrix[5]! - picture!.matrix[5]! + 6 + expected.radius) < 0.001);
  assert.ok(shadow!.width * shadow!.height <= 250000);
  for (const [i, value] of shadow!.matrix.entries()) assert.ok(Math.abs(value - expected.matrix[i]!) < 0.06, "recorded shadow bounds");
  for (const [i, alpha] of expected.profile.entries()) {
    const col = Math.floor((expected.size[0]! - 0.5 - i) / expected.size[0]! * shadow!.width);
    const at = (Math.floor(shadow!.height / 2) * shadow!.width + col) * 4;
    assert.deepEqual([...shadow!.decodedRgba!.slice(at, at + 3)], [192, 32, 64]);
    assert.ok(Math.abs(shadow!.decodedRgba![at + 3]! - Math.round(alpha / 2)) <= 6,
      `right edge ${i}: ${shadow!.decodedRgba![at + 3]} vs recorded ${Math.round(alpha / 2)}`);
  }
  const pixels = page.renderToBitmap({dpi: 72, hideText: true, cropRect: {x: 178, y: 50, width: 6, height: 1}}).data;
  for (const [x, rgb] of expected.samples.entries()) for (const [channel, value] of rgb.entries())
    assert.ok(Math.abs(pixels[x * 4 + channel]! - value) <= 6, `composited edge ${x}, channel ${channel}`);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "AlphaGammaBodymarker");
});

it("uses the same blur mask through the synchronous SDK", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-picture-shadow-blur/png-blur2.odt", import.meta.url)));
  const command = (await convert(input)).evaluateDisplayList(), sync = (await convert(input, true)).evaluateDisplayList();
  assert.equal(sync.images.length, command.images.length);
  for (const [i, image] of sync.images.entries()) {
    assert.deepEqual(image.decodedRgba, command.images[i]!.decodedRgba);
    for (const [j, value] of image.matrix.entries()) assert.ok(Math.abs(value - command.images[i]!.matrix[j]!) < 0.06);
  }
});

const media = [...readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/odt-picture-shadow-blur/png-blur2.odt", import.meta.url))))].find(([name]) => name.startsWith("Pictures/"))![1];
function document(properties: string, width = 72, height = 36) {
  const content = `<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:style="style" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:loext="loext">
    <office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties style:run-through="foreground" draw:shadow-offset-x="-3pt" draw:shadow-offset-y="-6pt" draw:shadow-color="#c02040" ${properties}/></style:style></office:automatic-styles>
    <office:body><office:text><text:p><draw:frame draw:style-name="Picture" text:anchor-type="page" svg:x="72pt" svg:y="72pt" svg:width="${width}pt" svg:height="${height}pt"><draw:image xlink:href="picture.png"/></draw:frame></text:p></office:text></office:body></office:document-content>`;
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(content), "picture.png": media});
}

it("keeps hidden, zero-radius and opacity controls, and signed blur offsets", async () => {
  for (const [visible, blur, opacity, maximum] of [[false, 2, 50, 0], [true, 0, 50, 0], [true, 2, 0, 0], [true, 2, 25, 66], [true, 2, 100, 255]] as const) {
    const page = await convert(document(`draw:shadow="${visible ? "visible" : "hidden"}" loext:shadow-blur="${blur}pt" draw:shadow-opacity="${opacity}%"`));
    const {images, paths} = page.evaluateDisplayList();
    assert.equal(images.length, maximum ? 2 : 1);
    assert.equal(paths.length, visible && !blur ? 1 : 0, "zero radius stays a hard shadow");
    if (!maximum) continue;
    const [shadow, picture] = images;
    assert.ok(Math.abs(shadow!.matrix[4]! - picture!.matrix[4]! + 3 + blur) < 0.001);
    assert.ok(Math.abs(shadow!.matrix[5]! - picture!.matrix[5]! - 6 + blur) < 0.001);
    assert.equal(shadow!.decodedRgba!.reduce((max, value, i) => i % 4 === 3 ? Math.max(max, value) : max, 0), maximum);
  }
});

it("caps huge picture blur masks independently of authored dimensions", async () => {
  const page = await convert(document('draw:shadow="visible" loext:shadow-blur="100000pt"', 10000, 10000));
  const shadow = page.evaluateDisplayList().images[0]!;
  assert.ok(shadow.width * shadow.height <= 250000);
  assert.ok(shadow.decodedRgba!.some((value, i) => i % 4 === 3 && value > 0 && value < 255));
});

for (const failure of ["limit", "cancel"] as const) it(`keeps blur conversion atomic on ${failure}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-picture-shadow-blur/png-blur4.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: {...fs, async publish(...args) {
        if (failure === "cancel") controller.abort(new Error("cancel blur"));
        return fs.publish!(...args);
      }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
