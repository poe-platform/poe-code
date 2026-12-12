import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file"] as const)
for (const inherited of [false, true])
it(`preserves rectangle joins, corner pixels and following paint (${route}, inherited=${inherited})`, async () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  const names = ["Default", "Miter", "Round", "Bevel", "Default"];
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles><style:default-style style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="18pt" ${inherited ? 'draw:stroke-linejoin="bevel"' : ''}/></style:default-style>${["Miter", "Round", "Bevel"].map(name => `<style:style style:family="graphic" style:name="${name}"><style:graphic-properties draw:stroke-linejoin="${name.toLowerCase()}"/></style:style>`).join('')}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles>${names.map(name => `<style:style style:family="graphic" style:name="Child${name}" style:parent-style-name="${name}"/>`).join('')}</office:automatic-styles><office:body><office:presentation><draw:page>${names.map((name, index) => `<draw:rect draw:style-name="${inherited ? 'Child' : ''}${name}" svg:x="72pt" svg:y="${72 + index * 100}pt" svg:width="144pt" svg:height="72pt"/>`).join('')}</draw:page></office:presentation></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
    const paths = page.evaluateDisplayList().paths;
    // Recorded LibreOffice WASM 24.8.8.0.0 controls: default/round=1, miter=0, bevel=2.
    assert.deepEqual(paths.map(path => path.lineJoin ?? 0), [inherited ? 2 : 1, 0, 1, 2, inherited ? 2 : 1]);
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const pixel = (x: number, y: number) => [...raster.data.subarray((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)];
    paths.forEach((path, index) => {
      assert.deepEqual(path.segments, [{kind: "rect", x: 72, y: page.height - 144 - index * 100, width: 144, height: 72}]);
      assert.equal(path.strokeWidth, 18);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
      assert.deepEqual(pixel(64, 64 + index * 100), index === 1 ? [0, 0, 255] : [255, 255, 255]);
      assert.deepEqual(pixel(66, 66 + index * 100), (index === 3 || inherited && (index === 0 || index === 4)) ? [255, 255, 255] : [0, 0, 255]);
      assert.deepEqual(pixel(100, 100 + index * 100), [255, 0, 0]);
    });
  } finally { await fs.destroy(); }
});
