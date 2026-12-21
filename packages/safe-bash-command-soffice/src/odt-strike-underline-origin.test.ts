import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";

async function convert(name: string, route: "command" | "sync") {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-strike-underline-origin/${name}.odt`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(route === "sync" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/input.odt", "/input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Only underline
// weight changes. All five ordinary strikes in A<Mark>B<Off>F</Off>B</Mark>A
// share the text draw origins in both exports; Off disables only underline.
// The plain A<Mark>BC</Mark>D pair is the unaffected control. Width parity
// is tested separately; these recordings establish origin, Y, paint and thickness.
for (const sample of [
  {name: "off", text: "ABFBA", glyphX: [54.1, 66.1, 78.1, 89.1, 101.1], strikeX: [54.1, 66.1, 78.1, 89.1, 101.1]},
  {name: "plain", text: "ABCD", glyphX: [54.1, 66.1, 78.088, 91.1], strikeX: [54.1, 66.1, 91.1]}
]) for (const route of ["command", "sync"] as const)
it(`keeps ordinary strike origins independent of underline weight (${sample.name}, ${route})`, async () => {
  const auto = await convert(`underline-${sample.name}-auto`, route);
  const bold = await convert(`underline-${sample.name}-bold`, route);
  assert.deepEqual(bold.glyphs, auto.glyphs, "underline weight must preserve every glyph property");
  const strikes = (page: typeof auto) => page.paths.filter(path => {
    const start = path.segments[0];
    return start?.kind === "move" && start.y > page.glyphs[0]!.baselineY;
  });
  for (const page of [auto, bold]) {
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), sample.text);
    for (const [index, glyph] of page.glyphs.entries()) {
      assert.equal(glyph.fontName, "LiberationSans");
      assert.equal(glyph.fontSize, 18);
      assert.deepEqual(glyph.matrix, [1, 0, 0, 1, sample.glyphX[index], 721.1]);
      for (const [channel, expected] of Object.entries({r: 52 / 255, g: 102 / 255, b: 163 / 255})) {
        assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - expected) < 1e-6);
      }
    }
    const paths = strikes(page);
    assert.equal(paths.length, sample.strikeX.length);
    for (const [index, path] of paths.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.x, sample.strikeX[index], `portion ${index} follows its physical text origin`);
      assert.equal(start.y, 721.1 + 4.7);
      assert.equal(end.y, start.y);
      assert.equal(path.strokeWidth, 1);
      assert.deepEqual(path.strokeColor, page.glyphs[0]!.color);
    }
  }
  assert.deepEqual(strikes(bold), strikes(auto), "underline weight must preserve the complete strike paths");
});
