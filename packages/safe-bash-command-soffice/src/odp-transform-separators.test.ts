import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

function deck(shape: "rect" | "line", transform: string) {
  const geometry = shape === "rect" ? 'svg:x="12pt" svg:y="24pt" svg:width="40pt" svg:height="20pt"'
    : 'svg:x1="12pt" svg:y1="24pt" svg:x2="52pt" svg:y2="44pt"';
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style"><office:automatic-styles><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:${shape} draw:style-name="G" ${geometry} draw:transform="${transform}"/></draw:page></office:presentation></office:body></office:document-content>`)});
}

for (const shape of ["rect", "line"] as const) for (const route of ["command", "file"] as const)
it(`preserves ${shape} geometry and operation order across transform separators (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    let control: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]> | undefined;
    for (const separator of [" ", ",", " , "]) for (const argumentSeparator of [" ", ","]) {
      const transform = [`translate (100pt${argumentSeparator}100pt)`, `scale (2${argumentSeparator}0.5)`, `translate (20pt${argumentSeparator}40pt)`].join(separator);
      const input = deck(shape, transform);
      await writeFuseFile(fs, "/input.odp", input);
      const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
      let diagnostic = "";
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0, `${transform}: ${diagnostic}`);
      assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
      const pdf = await PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      const display = pdf.getPage(0).evaluateDisplayList(), height = pdf.extractPages()[0]!.height;
      const points = display.paths[0]!.segments.flatMap(segment => segment.kind === "move" || segment.kind === "line"
        ? [[segment.x, height - segment.y]] : []);
      const expected = shape === "rect" ? [[244, 102], [324, 102], [324, 112], [244, 112]] : [[244, 102], [324, 112]];
      assert.equal(points.length, expected.length);
      for (const point of expected) assert.ok(points.some(actual => Math.abs(actual[0]! - point[0]!) < 0.01
        && Math.abs(actual[1]! - point[1]!) < 0.01), `missing ${point} in ${JSON.stringify(points)}`);
      assert.equal(display.paths[0]!.strokeWidth, 2);
      if (control) assert.deepEqual(display, control);
      else control = display;
    }
  } finally { await fs.destroy(); }
});

for (const shape of ["rect", "line"] as const) for (const transform of [
  ",translate(10pt)", "translate(10pt),", "translate(10pt),  ",
  "translate(10pt),,scale(2)", "translate(10pt), ,scale(2)",
  "translate(10pt),unknown(2)", "translate(10pt),scale(nope)",
  "translate(10pt),scale(2", "translate(10pt),scale(2) trailing",
  "scale(1e308),scale(1e308)", "translate(1pt),".repeat(400) + "scale(2)"
]) it(`rejects malformed or unbounded ${shape} transform ${transform.slice(0, 70)}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = deck(shape, transform), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odp", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
