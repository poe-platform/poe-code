import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><body>${body}</body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.051, `${actual} != ${expected}`);

for (const route of ["command", "file"] as const) {
  // Recorded LibreOffice WASM 24.8.8 / @matbee/libreoffice-converter 2.7.2:
  // the last cell to After gap is 13.8pt with zero padding, 19.8pt with 8px.
  for (const rows of [1, 2]) for (const padding of [0, 8]) {
    test(`HTML ${rows}-row table flows into After with ${padding}px padding (${route})`, async () => {
      const cells = `<tr><td style="font-family:Arial;font-size:12pt">A</td></tr>${rows === 2 ? '<tr><td style="font-family:Arial;font-size:12pt">B</td></tr>' : ""}`;
      const glyphs = await convert(`<table border="0" cellpadding="${padding}">${cells}</table><p style="font-family:Arial;font-size:12pt;margin:0">After</p>`, route);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), (rows === 2 ? "AB" : "A") + "After");
      near(glyphs[rows - 1]!.baselineY - glyphs[rows]!.baselineY, padding ? 19.8 : 13.8);
      if (rows === 2) near(glyphs[0]!.baselineY - glyphs[1]!.baselineY, 13.8 + padding * 1.5);
    });
  }

  test(`HTML consecutive tables retain padding and surrounding paragraph margins (${route})`, async () => {
    for (const [size, pitch] of [[8, 9.2], [12, 13.8], [24, 27.6]] as const) {
      const style = `font-family:Arial;font-size:${size}pt`;
      let control: Awaited<ReturnType<typeof convert>> | undefined;
      for (const margin of [0, 9]) {
        const glyphs = await convert(`<p style="${style};margin:0 0 ${margin ? 7 : 0}pt">A</p><table border="0" cellpadding="8" style="${style}"><tr><td>B</td></tr></table><table border="0" cellpadding="0" style="${style}"><tr><td>C</td></tr></table><p style="${style};margin:${margin}pt 0 0">D</p>`, route);
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
        if (control) {
          near(control[0]!.baselineY, glyphs[0]!.baselineY);
          near(control[1]!.baselineY - glyphs[1]!.baselineY, 7);
          near(control[2]!.baselineY - glyphs[2]!.baselineY, 7);
          near(control[3]!.baselineY - glyphs[3]!.baselineY, 7 + margin);
        } else control = glyphs;
        near(glyphs[1]!.baselineY - glyphs[2]!.baselineY, pitch + 6);
        near(glyphs[2]!.baselineY - glyphs[3]!.baselineY, pitch + margin);
      }
    }
  });
}
