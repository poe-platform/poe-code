import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file", extension = "odp") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${extension}`, input);
    const args = ["--headless", "--convert-to", "pdf", `/input.${extension}`];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${extension}`), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

function assertColors(display: Awaited<ReturnType<typeof convert>>, runs: readonly (readonly [string, readonly number[]])[]) {
  assert.deepEqual(display.glyphs.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b]]),
    runs.flatMap(([text, color]) => Array.from(text, character => [character, color])));
}

for (const route of ["command", "file"] as const) {
  it(`preserves exact ODP table and body colors without changing glyphs or geometry (${route})`, async () => {
    const plain = await convert(new Uint8Array(await readFile(new URL("./fixtures/odp-cell-format-plain.odp", import.meta.url))), route);
    // Recorded LibreOffice WASM paints all four cells and BODY CONTROL in the authored RGB.
    assertColors(plain, [["A1B1A2B2BODY CONTROL", [0, 0, 0]]]);
    const geometry = (display: typeof plain) => display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix, g.bbox]);
    for (const [name, color] of [["red", [1, 0, 0]], ["blue", [0, 0, 1]]] as const) {
      const colored = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-cell-format-${name}.odp`, import.meta.url))), route);
      assertColors(colored, [["A1B1A2B2BODY CONTROL", color]]);
      assert.deepEqual(geometry(colored), geometry(plain));
      assert.deepEqual(colored.paths, plain.paths);
    }
  });

  for (const extension of ["odp", "odt"]) for (const defaults of [false, true]) {
    it(`scopes inherited, default and nested inline table colors in ${extension}, defaults=${defaults} (${route})`, async () => {
      const ns = 'xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:table="table" xmlns:text="text" xmlns:style="style" xmlns:fo="fo"';
      const table = '<table:table><table:table-row><table:table-cell><text:p text:style-name="Child">R<text:span text:style-name="Blue">é<text:span text:style-name="Black">K</text:span>B</text:span>R</text:p><text:p>D</text:p></table:table-cell><table:table-cell><text:p>N</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p text:style-name="Child">R</text:p></table:table-cell></table:table-row></table:table>';
      const body = extension === "odp" ? `<office:presentation><draw:page><draw:frame svg:x="72pt" svg:y="72pt" svg:width="240pt" svg:height="120pt">${table}</draw:frame></draw:page></office:presentation>` : `<office:text>${table}</office:text>`;
      const encode = (text: string) => new TextEncoder().encode(text);
      const input = createStoredZipArchive({
        "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Red"/><style:style style:name="Blue" style:family="text"><style:text-properties fo:color="#0000ff"/></style:style><style:style style:name="Black" style:family="text"><style:text-properties fo:color="#000000"/></style:style></office:automatic-styles><office:body>${body}</office:body></office:document-content>`),
        "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${defaults ? '<style:default-style style:family="paragraph"><style:text-properties fo:color="#00ff00"/></style:default-style>' : ""}<style:style style:name="Red" style:family="paragraph"><style:text-properties fo:color="#ff0000"/></style:style></office:styles></office:document-styles>`)
      });
      assertColors(await convert(input, route, extension), [["R", [1, 0, 0]], ["é", [0, 0, 1]], ["K", [0, 0, 0]], ["B", [0, 0, 1]], ["R", [1, 0, 0]], ["DN", defaults ? [0, 1, 0] : [0, 0, 0]], ["R", [1, 0, 0]]]);
    });
  }
}
