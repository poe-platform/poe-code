import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-picture-glow/reference.json" with {type: "json"};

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

for (const kind of ["png", "jpeg"]) it(`renders recorded ODT picture glow (${kind})`, async t => {
  const baseline = (await convert(new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-glow/${kind}-baseline.odt`, import.meta.url))))).evaluateDisplayList();
  for (const expected of reference.cases.filter(item => item.kind === kind)) await t.test(expected.variant, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-glow/${expected.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
    const page = await convert(input), display = page.evaluateDisplayList();
    assert.equal(display.images.length, expected.radius ? 2 : 1, "glow behind the original picture");
    const picture = display.images.at(-1)!;
    assert.deepEqual(picture.matrix, baseline.images[0]!.matrix, "picture layout stays fixed");
    if (expected.variant !== "combined") assert.deepEqual(picture.decodedRgba, baseline.images[0]!.decodedRgba, "source pixels stay intact");
    assert.deepEqual(display.glyphs, baseline.glyphs, "text layout stays fixed");
    if (!expected.radius) return;
    const halo = display.images[0]!;
    assert.ok(halo.width * halo.height <= 250000);
    const bounds = [halo.matrix[4], page.height - halo.matrix[5] - halo.matrix[3], halo.matrix[4] + halo.matrix[0], page.height - halo.matrix[5]];
    for (const [i, value] of bounds.entries()) assert.ok(Math.abs(value - expected.bbox![i]!) < 0.06, `halo bounds ${i}: ${value} vs ${expected.bbox![i]}`);
    // Combined soft-edge alpha is owned separately; this regression owns its glow layer.
    if (expected.variant === "combined") return;
    for (const vertical of [false, true]) for (const [i, alpha] of (vertical ? expected.topProfile! : expected.profile!).entries()) {
      // Compare physical positions across the recorded 300-DPI export and our
      // bounded 600-DPI mask; allow eight alpha levels for raster resampling.
      const size = vertical ? halo.height : halo.width, referenceSize = expected.size![vertical ? 1 : 0]!;
      const position = (i + 0.5) / referenceSize * size - 0.5, pixel = Math.floor(position);
      const at = (vertical ? pixel * halo.width + Math.floor(halo.width / 2) : Math.floor(halo.height / 2) * halo.width + pixel) * 4 + 3;
      const next = at + (vertical ? halo.width : 1) * 4;
      const actual = halo.decodedRgba![at]! * (1 - position + pixel) + halo.decodedRgba![next]! * (position - pixel);
      assert.ok(Math.abs(actual - alpha) <= 8, `alpha ${vertical ? "top" : "left"} ${i}: ${actual} vs ${alpha}`);
    }
    if (expected.radius !== 4) return;
    const pixels = page.renderToBitmap({dpi: 72, hideText: true, cropRect: {x: 101, y: 50, width: 4, height: 1}}).data;
    for (const [x, rgb] of expected.samples!.entries()) for (const [channel, value] of rgb.entries())
      assert.ok(Math.abs(pixels[x * 4 + channel]! - value) <= 6, `edge pixel ${x}, channel ${channel}: ${pixels[x * 4 + channel]} vs ${value}`);
  });
});

it("uses the same glow through the synchronous SDK", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-picture-glow/png-glow4.odt", import.meta.url)));
  const command = (await convert(input)).evaluateDisplayList(), sync = (await convert(input, true)).evaluateDisplayList();
  assert.equal(sync.images.length, 2);
  for (const [i, image] of sync.images.entries()) {
    assert.deepEqual(image.decodedRgba, command.images[i]!.decodedRgba);
    for (const [j, value] of image.matrix.entries()) assert.ok(Math.abs(value - command.images[i]!.matrix[j]!) < 0.06);
  }
});

function document(properties: string, placement = "as-char", width = 72, height = 36) {
  const frame = (style: string) => `<text:p><draw:frame draw:style-name="${style}" text:anchor-type="${placement}" svg:x="72pt" svg:y="72pt" svg:width="${width}pt" svg:height="${height}pt"><draw:image xlink:href="picture.png"/></draw:frame></text:p>`;
  return createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:loext="loext"><office:automatic-styles>
      <style:style style:name="Glow" style:family="graphic"><style:graphic-properties style:run-through="foreground" ${properties}/></style:style>
      <style:style style:name="Plain" style:family="graphic"><style:graphic-properties style:run-through="foreground"/></style:style>
      <style:style style:name="Writer" style:family="graphic" style:parent-style-name="Graphics"><style:graphic-properties style:run-through="foreground" ${properties}/></style:style>
      </office:automatic-styles><office:body><office:text>${["Glow", "Plain", "Writer"].map(frame).join("")}</office:text></office:body></office:document-content>`),
    "picture.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 255)})
  });
}

for (const placement of ["as-char", "page"]) it(`keeps glow local to Draw pictures (${placement})`, async () => {
  const input = document('loext:glow-radius="4pt" loext:glow-color="#c02040" loext:glow-transparency="50%"', placement);
  for (const sync of [false, true]) {
    const display = (await convert(input, sync)).evaluateDisplayList();
    assert.equal(display.images.length, 4, "one halo and three unchanged pictures");
    const [halo, picture] = display.images;
    assert.equal(halo!.matrix[0], 80);
    assert.equal(halo!.matrix[3], 44);
    assert.ok(Math.abs(halo!.matrix[4] - picture!.matrix[4] + 4) < 0.001);
    assert.ok(Math.abs(halo!.matrix[5] - picture!.matrix[5] + 4) < 0.001);
    for (const image of display.images.slice(1)) assert.deepEqual([...image.decodedRgba!], [225, 35, 45, 255]);
  }
});

it("caps glow allocation independently of picture size and radius", async () => {
  const display = (await convert(document('loext:glow-radius="100000pt"', "page", 10000, 10000))).evaluateDisplayList();
  const halo = display.images[0]!;
  assert.ok(halo.width * halo.height <= 250000);
  assert.ok(halo.decodedRgba!.some((value, i) => i % 4 === 3 && value > 0 && value < 255));
});

it("rejects malformed glow without publishing a partial PDF", async () => {
  for (const properties of ['loext:glow-radius="-1pt"', 'loext:glow-radius="NaNpt"', 'loext:glow-radius="4pt" loext:glow-transparency="101%"', 'loext:glow-radius="4pt" loext:glow-color="#zz0000"']) {
    const input = document(properties), previous = new TextEncoder().encode("previous PDF");
    const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(files.get("/input.odt"), input);
    assert.deepEqual(files.get("/input.pdf"), previous);
  }
});

for (const failure of ["limit", "cancel"] as const) it(`keeps glow conversion atomic on ${failure}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-picture-glow/png-glow4.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: {...fs, async publish(...args) {
        if (failure === "cancel") controller.abort(new Error("cancel glow"));
        return fs.publish!(...args);
      }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
