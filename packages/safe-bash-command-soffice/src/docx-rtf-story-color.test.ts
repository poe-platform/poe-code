import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    return await readFuseFile(fs, "/input.rtf");
  } finally {await fs.destroy();}
}
function inspect(bytes: Uint8Array, expected: [string, string, number][]) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const actual: [string, string, number][] = [];
  let story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") for (const char of event.value) if (char.trim()) {
      actual.push([story, char, event.color]);
    }
    step = parser.next(value);
  }
  assert.deepEqual(actual, expected.flatMap(([kind, text, color]) => [...text].filter(char => char.trim()).map(char => [kind, char, color])));
}
for (const route of ["command", "file"] as const) {
  for (const kind of ["header", "footer"] as const) for (const formatting of ["direct", "inherited"]) {
    it(`preserves supplied ${kind} ${formatting} color as editable RTF (${route})`, async () => {
      // Recorded LibreOffice WASM 24.8.8, converter 2.7.2: direct and inherited
      // story text reopen as FF0000; the ordinary body remains black.
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-color/docx-rtf-story-prop-next-${kind}-color-${formatting}.docx`, import.meta.url)));
      inspect(await convert(input, route), [[kind, `${kind.toUpperCase()} marker`, 0xff0000], ["body", "BODY marker", 0]]);
    });
  }
  it(`inherits story color through basedOn and scopes mixed run resets and overrides (${route})`, async () => {
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const run = (text: string, color?: string) => `<w:r>${color === undefined ? "" : `<w:rPr><w:color w:val="${color}"/></w:rPr>`}<w:t>${text}</w:t></w:r>`;
    const paragraph = (style: string, runs: string) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${runs}</w:p>`;
    const story = paragraph("Red", run("Named")) + paragraph("Child", run("Chain"))
      + paragraph("Child", run("Black", "000000") + run("Inherited") + run("Auto", "auto") + run("Restored") + run("Blue", "0000FF") + run("RedAgain"))
      + paragraph("Override", run("StyleOverride"))
      + paragraph("", run("Plain") + run("Direct", "FF0000") + run("PlainAgain"));
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("", run("BODY marker") + run("BlueBody", "0000FF") + run("PlainBody"))}${paragraph("Child", run("InheritedBody"))}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
      "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Red"><w:rPr><w:color w:val="FF0000"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Middle"><w:basedOn w:val="Red"/></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Middle"/></w:style><w:style w:type="paragraph" w:styleId="Override"><w:basedOn w:val="Child"/><w:rPr><w:color w:val="0000FF"/></w:rPr></w:style></w:styles>`),
      "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
      "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
    });
    const expected: [string, string, number][] = ["header", "footer"].flatMap(kind => [
      [kind, "NamedChain", 0xff0000], [kind, "Black", 0], [kind, "Inherited", 0xff0000],
      [kind, "Auto", 0], [kind, "Restored", 0xff0000], [kind, "Blue", 0x0000ff], [kind, "RedAgain", 0xff0000],
      [kind, "StyleOverride", 0x0000ff], [kind, "Plain", 0], [kind, "Direct", 0xff0000], [kind, "PlainAgain", 0]
    ] as [string, string, number][]);
    inspect(await convert(input, route), [...expected, ["body", "BODY marker", 0], ["body", "BlueBody", 0x0000ff], ["body", "PlainBody", 0], ["body", "InheritedBody", 0xff0000]]);
  });
}
