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
for (const route of ["command", "file"] as const) for (const [name, alpha] of [["stroke0", 0], ["stroke25", 0.25], ["stroke50", 0.5], ["stroke100", 1], ["inherited", 0.5], ["mixed", 0.75]] as const)
it(`renders rectangle ${name} (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-rectangle-opacity/odp-outline-alpha-rectangle-${name}.odp`, import.meta.url))), route);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  const page = pdf.getPage(0), raster = decodePngImage(page.renderToPng({scale: 2}));
  const remaining = Math.round(255 * (1 - alpha));
  assert.deepEqual(sample(raster, 140, 200), [remaining, remaining, 255]);
  const fill = name === "mixed" ? [255, 191, 191] : [255, 255, 255];
  sample(raster, 200, 200).forEach((v, i) => assert.ok(Math.abs(v - fill[i]!) <= 1));
  const inside = fill.map((v, i) => Math.round(v * (1 - alpha) + (i === 2 ? 255 * alpha : 0)));
  sample(raster, 146, 200).forEach((v, i) => assert.ok(Math.abs(v - inside[i]!) <= 1, `${v} != ${inside[i]}`));
  const path = page.evaluateDisplayList().paths.find(path => path.strokeColor);
  if (alpha > 0) {
    assert.equal(path!.strokeWidth, 6);
    assert.deepEqual(path!.strokeColor, {r: 0, g: 0, b: 1});
    assert.deepEqual(path!.segments, [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
  }
});
for (const mode of ["cancel", "budget", "invalid"] as const) it(`keeps translucent rectangle output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const input = mode === "invalid" ? createStoredZipArchive({"content.xml": encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="Bad" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-opacity="101%"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:rect draw:style-name="Bad" svg:x="40pt" svg:y="40pt" svg:width="200pt" svg:height="40pt"/></draw:page></office:presentation></office:body></office:document-content>')})
    : new Uint8Array(await readFile(new URL("./fixtures/odp-rectangle-opacity/odp-outline-alpha-rectangle-stroke50.odp", import.meta.url)));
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
      assert.ok(diagnostic.includes("Invalid ODP rectangle stroke opacity"));
    } else await assert.rejects(conversion, error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});

it("restores opaque shape and text painting after a translucent rectangle", async () => {
  const deck = (alpha: number) => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text"><office:automatic-styles><style:style style:name="Half" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:opacity="25%" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="6pt" svg:stroke-opacity="${alpha}%"/></style:style><style:style style:name="Opaque" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#00ff00" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="6pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:rect draw:style-name="Half" svg:x="40pt" svg:y="40pt" svg:width="100pt" svg:height="50pt"/><draw:rect draw:style-name="Opaque" svg:x="40pt" svg:y="140pt" svg:width="100pt" svg:height="50pt"/><draw:frame svg:x="40pt" svg:y="220pt" svg:width="200pt" svg:height="50pt"><draw:text-box><text:p>Opaque marker</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
  const pdf = await convert(deck(50), "command"), control = await convert(deck(100), "command");
  assert.equal(pdf.extractText().trim(), "Opaque marker");
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 1}));
  const opaque = decodePngImage(control.getPage(0).renderToPng({scale: 1}));
  assert.deepEqual(sample(raster, 40, 160), [0, 0, 255]);
  assert.deepEqual(sample(raster, 80, 160), [0, 255, 0]);
  assert.deepEqual(raster.data.subarray(120 * raster.width * 4), opaque.data.subarray(120 * opaque.width * 4));
});
