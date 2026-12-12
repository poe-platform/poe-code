import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM (LibreOffice 24.8.8.0.0).
// Compare every painted position, including the far end of repeated patterns.
for (const shape of ["line", "ellipse"]) for (const width of [2, 6])
for (const metric of ["authored", "mm100"]) it(`aligns ${shape} relative dashes at ${width}pt (${metric})`, async () => {
  const name = `${shape}-${width}-${metric}`;
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-relative-dash/${name}.odp`, import.meta.url))));
  const oracle = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/odp-relative-dash/${name}.pdf`, import.meta.url))));
  const page = pdf.getPage(0), paths = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 3);
  assert.deepEqual(paths[1]!.dashArray ?? [], []);
  for (const path of paths) assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(paths[0]!.strokeWidth, metric === "authored" ? width : Math.round(width * 2540 / 72) * 72 / 2540);
  const actual = decodePngImage(page.renderToPng({scale: 4}));
  const expected = decodePngImage(oracle.getPage(0).renderToPng({scale: 4}));
  assert.equal(actual.width, expected.width);
  assert.equal(actual.height, expected.height);
  const blue = (data: Uint8Array, i: number) => data[i]! < 100 && data[i + 1]! < 100 && data[i + 2]! > 200;
  const nearby = (data: Uint8Array, i: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
      if (blue(data, i + (dy * actual.width + dx) * 4)) return true;
    return false;
  };
  let painted = 0, displaced = 0;
  for (let i = 0; i < actual.data.length; i += 4) {
    const a = blue(actual.data, i), b = blue(expected.data, i);
    if (a) painted++;
    if (a && !nearby(expected.data, i) || b && !nearby(actual.data, i)) displaced++;
  }
  assert.ok(painted > 2000);
  assert.equal(displaced, 0, "painted positions displaced by more than 0.25pt");
});
