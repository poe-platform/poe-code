import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-image-horizontal/reference.json" with {type: "json"};

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function convert(input: Uint8Array, route: "sync" | "file" | "command") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "file"
      ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    if (route !== "sync") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

for (const route of ["sync", "file", "command"] as const)
for (const kind of ["png", "jpeg"]) it(`matches recorded ODT horizontal reflection pixels (${kind}, ${route})`, async () => {
  const cases = reference.cases.filter(value => value.file.startsWith(kind));
  let baseline: Awaited<ReturnType<typeof convert>> | undefined;
  for (const expected of cases) {
    if (route === "command" && !expected.horizontal && !expected.file.includes("plain")) continue;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-image-horizontal/${expected.file}`, import.meta.url)));
    assert.equal(hash(input), expected.sha256);
    const display = await convert(input, route);
    baseline ??= display;
    assert.deepEqual(display.glyphs, baseline.glyphs, "reflection preserves body text and placement");
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "AlphaGammaBodymarker");
    assert.equal(display.images.length, 1);
    const image = display.images[0]!, plain = baseline.images[0]!;
    assert.deepEqual(image.matrix.slice(0, 4), [expected.horizontal ? -72 : 72, 0, 0, 36]);
    assert.ok(Math.abs(image.matrix[4] + (expected.horizontal ? -72 : 0) - plain.matrix[4]) < 1e-8);
    assert.equal(image.matrix[5], plain.matrix[5]);
    assert.deepEqual(image.decodedRgba, plain.decodedRgba, "reflection keeps the image resource intact");
    // WASM reflects the encoded raster; our PDF uses the existing image matrix.
    // Compare every oriented RGB pixel independently of those representations.
    const rgb = new Uint8Array(24 * 12 * 3);
    for (let y = 0; y < 12; y++) for (let x = 0; x < 24; x++) {
      const source = (y * 24 + (image.matrix[0] < 0 ? 23 - x : x)) * 4;
      rgb.set(image.decodedRgba!.subarray(source, source + 3), (y * 24 + x) * 3);
    }
    if (expected.rgb) {
      const recorded = Buffer.from(expected.rgb, "base64");
      assert.equal(hash(recorded), expected.pixelsSHA256);
      // The embedded JPEG is unchanged. The JS JPEG decoder differs from
      // libjpeg's recorded RGB by at most two levels, including plain controls.
      for (const [index, value] of rgb.entries()) assert.ok(Math.abs(value - recorded[index]!) <= 2, `RGB sample ${index}`);
    } else assert.equal(hash(rgb), expected.pixelsSHA256, expected.file);
  }
});

for (const route of ["sync", "file"] as const) it(`inherits ODT picture reflection for inline and standalone frames (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-image-horizontal/png-plain.odt", import.meta.url)));
  const media = readZipArchiveEntries(input).get("Pictures/picture.png")!;
  for (const [mode, horizontal] of [["parent", true], ["none", false], ["default", true], ["block", true], ["page", true]] as const) {
    const frame = `<draw:frame draw:style-name="Child" text:anchor-type="${mode === "page" ? "page" : "as-char"}" svg:x="54pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame>`;
    const content = `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent">${mode === "none" ? '<style:graphic-properties style:mirror="none"/>' : ""}</style:style></office:automatic-styles><office:body><office:text><text:p>Before${mode === "block" ? "" : frame}After</text:p>${mode === "block" ? `<text:p>${frame}</text:p>` : ""}</office:text></office:body></office:document-content>`;
    const styles = `<office:document-styles xmlns:office="office" xmlns:style="style"><office:styles>${mode === "default" ? '<style:default-style style:family="graphic"><style:graphic-properties style:mirror="horizontal"/></style:default-style>' : '<style:style style:name="Parent" style:family="graphic"><style:graphic-properties style:mirror="horizontal"/></style:style>'}</office:styles></office:document-styles>`;
    const document = createStoredZipArchive({"content.xml": new TextEncoder().encode(content), "styles.xml": new TextEncoder().encode(styles), "picture.png": media});
    const display = await convert(document, route);
    assert.equal(display.images.length, 1);
    assert.deepEqual(display.images[0]!.matrix.slice(0, 4), [horizontal ? -72 : 72, 0, 0, 36], mode);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  }
});

for (const failure of ["limit", "cancel"] as const) it(`keeps reflected ODT conversion bounded and atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-image-horizontal/jpeg-mirror-horizontal.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: {...fs, async read(...args) {
        assert.ok(args[3] <= 16384);
        const bytes = await fs.read(...args);
        if (failure === "cancel") controller.abort(new Error("cancel reflection"));
        return bytes;
      }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => error instanceof Error && error.message.toLowerCase().includes(failure));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
