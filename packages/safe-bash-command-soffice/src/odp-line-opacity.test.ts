import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function sample(raster: ReturnType<typeof decodePngImage>, x: number, y: number) {
  const offset = (y * raster.width + x) * 4;
  return [...raster.data.subarray(offset, offset + 3)];
}
for (const route of ["command", "file"] as const) {
  it(`matches recorded WASM line-opacity pixels (${route})`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odp-line/half-opacity.odp", import.meta.url))), route);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
    assert.deepEqual(display.paths[0]!.segments, [{kind: "move", x: 72, y: 468}, {kind: "line", x: 216, y: 396}]);
    assert.deepEqual(display.paths[0]!.strokeColor, {r: 0, g: 0, b: 1});
    assert.equal(display.paths[0]!.strokeWidth, 2);
    // LibreOffice WASM 24.8.8.0.0 uses a transparency group: its effective
    // center pixel is RGB(128,128,255), even though direct path alpha is 1.
    assert.deepEqual(sample(decodePngImage(page.renderToPng({scale: 1})), 144, 108), [128, 128, 255]);
  });
  for (const backdrop of ["#ffffff", "#ff0000"]) for (const inherited of [false, true])
  it(`composites line opacity over ${backdrop}, inherited=${inherited} (${route})`, async () => {
    const pdf = await convert(createStoredZipArchive({
      "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles><style:default-style style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-width="8pt" svg:stroke-color="#0000ff" ${inherited ? 'svg:stroke-opacity="50%"' : ''}/></style:default-style><style:style style:name="Parent" style:family="graphic"><style:graphic-properties ${inherited ? '' : 'svg:stroke-opacity="50%"'}/></style:style></office:styles></office:document-styles>`),
      "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="Half" style:family="graphic" style:parent-style-name="Parent"/>${[["Opaque", "100%"], ["Hidden", "0%"]].map(([name, opacity]) => `<style:style style:name="${name}" style:family="graphic" style:parent-style-name="Half"><style:graphic-properties svg:stroke-opacity="${opacity}"/></style:style>`).join('')}<style:style style:name="Backdrop" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="${backdrop}" draw:stroke="none"/></style:style><style:style style:name="Following" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#00ff00" draw:stroke="none"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:rect draw:style-name="Backdrop" svg:x="20pt" svg:y="20pt" svg:width="200pt" svg:height="240pt"/>${["Half", "Opaque", "Hidden", "Default", "Half"].map((name, index) => `<draw:line draw:style-name="${name}" svg:x1="40pt" svg:y1="${40 + index * 40}pt" svg:x2="200pt" svg:y2="${40 + index * 40}pt"/>`).join('')}<draw:rect draw:style-name="Following" svg:x="40pt" svg:y="230pt" svg:width="160pt" svg:height="20pt"/></draw:page></office:presentation></office:body></office:document-content>`)
    }), route);
    const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 1}));
    const background = backdrop === "#ffffff" ? [255, 255, 255] : [255, 0, 0];
    const half = backdrop === "#ffffff" ? [128, 128, 255] : [128, 0, 128];
    assert.deepEqual(sample(raster, 100, 40), half);
    assert.deepEqual(sample(raster, 100, 80), [0, 0, 255]);
    assert.deepEqual(sample(raster, 100, 120), background);
    assert.deepEqual(sample(raster, 100, 160), inherited ? half : [0, 0, 255]);
    assert.deepEqual(sample(raster, 100, 200), half);
    assert.deepEqual(sample(raster, 100, 240), [0, 255, 0]);
    assert.deepEqual(sample(raster, 30, 40), background);
  });
}

for (const mode of ["cancel", "budget", "invalid"] as const) it(`keeps translucent line output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const input = mode === "invalid" ? createStoredZipArchive({"content.xml": encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="Bad" style:family="graphic"><style:graphic-properties svg:stroke-opacity="101%"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:line draw:style-name="Bad" svg:x1="40pt" svg:y1="40pt" svg:x2="200pt" svg:y2="40pt"/></draw:page></office:presentation></office:body></office:document-content>')})
    : new Uint8Array(await readFile(new URL("./fixtures/odp-line/half-opacity.odp", import.meta.url)));
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    let diagnostic = "";
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    if (mode === "invalid") {
      assert.notEqual((await conversion).exitCode, 0);
      assert.ok(diagnostic.includes("Invalid ODP line opacity"));
    } else await assert.rejects(conversion, error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
