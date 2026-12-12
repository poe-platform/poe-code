import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const variants = ["bare", "start", "both", "short-both"];
function deck(opacity: number, backdrop: string) {
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:fo="fo"';
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><draw:marker draw:name="Triangle" svg:viewBox="0 0 20 30" svg:d="M10 0 20 30 0 30 Z"/><draw:marker draw:name="Diamond" svg:viewBox="0 0 20 30" svg:d="M10 0 20 15 10 30 0 15 Z"/></office:styles><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="320pt" fo:page-height="160pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${variants.map(name => `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt" svg:stroke-opacity="${opacity}%" ${name !== "bare" ? 'draw:marker-start="Triangle" draw:marker-start-width="12pt"' : ''} ${name.includes("both") ? 'draw:marker-end="Diamond" draw:marker-end-width="12pt"' : ''}/></style:style>`).join('')}<style:style style:name="Backdrop" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="${backdrop}" draw:stroke="none"/></style:style><style:style style:name="Follower" style:family="graphic"><style:graphic-properties draw:stroke="solid" svg:stroke-color="#ff0000" svg:stroke-width="2pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page draw:master-page-name="Default"><draw:rect draw:style-name="Backdrop" svg:x="0pt" svg:y="0pt" svg:width="320pt" svg:height="160pt"/>${variants.map((name, index) => `<draw:line draw:style-name="${name}" svg:x1="72pt" svg:y1="${20 + index * 28}pt" svg:x2="${name === "short-both" ? 84 : 288}pt" svg:y2="${20 + index * 28}pt"/>`).join('')}<draw:line draw:style-name="Follower" svg:x1="72pt" svg:y1="140pt" svg:x2="288pt" svg:y2="140pt"/></draw:page></office:presentation></office:body></office:document-content>`)
  });
}

// LibreOffice WASM 24.8.8.0.0 (core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1)
// paints all four silhouettes at 50% without any pixels darker than RGB128,128,255.
// The 25% oracle rounds alpha differently; compare composition, not that quantization.
for (const route of ["command", "file"] as const) for (const backdrop of ["#ffffff", "#00ff00"])
for (const opacity of [0, 25, 50, 100]) it(`composites complete ODP lines once: ${opacity}% over ${backdrop} (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = deck(opacity, backdrop);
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
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
    const raster = page.renderToBitmap({scale: 4});
    const sample = (x: number, y: number) => [...raster.data.subarray((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)];
    const remaining = Math.round(255 * (1 - opacity / 100));
    const expected = [backdrop === "#ffffff" ? remaining : 0, remaining, backdrop === "#ffffff" ? 255 : Math.round(255 * opacity / 100)];
    for (const [index, name] of variants.entries()) {
      let dark = 0;
      for (let y = (12 + index * 28) * 4; y < (28 + index * 28) * 4; y++)
        for (let x = 64 * 4; x < 296 * 4; x++) if (raster.data[(y * raster.width + x) * 4 + 1]! < remaining - 1) dark++;
      assert.equal(dark, 0, `${name}: no repeated alpha in shaft/marker or marker/marker overlaps`);
      // The rasterizer rounds group alpha to an 8-bit intermediate.
      const actual = sample(80 * 4, (20 + index * 28) * 4);
      assert.ok(actual.every((value, channel) => Math.abs(value - expected[channel]!) <= 1), `${name}: interior ${actual}, expected ${expected}`);
    }
    assert.deepEqual(sample(100 * 4, 140 * 4), [255, 0, 0], "following line stays opaque");
  } finally { await fs.destroy(); }
});

for (const failure of ["storage", "cancellation", "output limit"] as const)
it(`keeps grouped line output bounded and atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck(50, "#ffffff"), previous = encode("previous PDF");
  let injected = false, largest = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    if (new TextDecoder().decode(bytes).includes("/Group << /S /Transparency")) {
      injected = true;
      if (failure === "storage") throw new Error("line group storage failed");
      if (failure === "cancellation") controller.abort();
    }
    await write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odp", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "storage") {
      assert.equal((await operation).exitCode, 1);
      assert.ok(diagnostic.includes("line group storage failed"));
    } else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.ok(largest <= 16384, `largest write: ${largest}`);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
