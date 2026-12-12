import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxFontFamilies } from "./docx-run-font.js";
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
function inspect(bytes: Uint8Array, expected: [string, string, string][]) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const fonts = new Map<number, number>();
  const actual: [string, string, string][] = [];
  let story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "font-write") fonts.set(event.index, event.value);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") for (const char of event.value) if (char.trim()) {
      actual.push([story, char, docxFontFamilies[fonts.get(event.font) ?? 2]!]);
    }
    step = parser.next(value);
  }
  assert.deepEqual(actual, expected.flatMap(([kind, text, family]) => [...text].filter(char => char.trim()).map(char => [kind, char, family])));
}
for (const route of ["command", "file"] as const) {
  for (const kind of ["header", "footer"] as const) for (const formatting of ["direct", "inherited"]) {
    it(`preserves supplied ${kind} ${formatting} font as editable RTF (${route})`, async () => {
      // Recorded LibreOffice WASM 24.8.8, converter 2.7.2: direct and inherited
      // Courier New reopen as LiberationMono; the body remains LiberationSans.
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-font/docx-rtf-story-prop-next-${kind}-font-${formatting}.docx`, import.meta.url)));
      inspect(await convert(input, route), [[kind, `${kind.toUpperCase()} marker`, "Courier"], ["body", "BODY marker", "Arial"]]);
    });
  }
  it(`inherits story fonts through basedOn and scopes mixed run overrides (${route})`, async () => {
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const font = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
    const run = (text: string, family?: string) => `<w:r>${family === undefined ? "" : `<w:rPr>${font(family)}</w:rPr>`}<w:t>${text}</w:t></w:r>`;
    const paragraph = (style: string, runs: string) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${runs}</w:p>`;
    const story = paragraph("Mono", run("Named")) + paragraph("Child", run("Chain"))
      + paragraph("Child", run("Reset", "Times New Roman") + run("Inherited") + run("Sans", "Arial") + run("Restored"))
      + paragraph("Override", run("StyleOverride"))
      + paragraph("", run("Plain") + run("Direct", "Courier New") + run("PlainAgain"));
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("", run("BODY marker", "Arial") + run("MonoBody", "Courier New") + run("PlainBody", "Times New Roman"))}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
      "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:rPr>${font("Times New Roman")}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Mono"><w:rPr>${font("Courier New")}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Middle"><w:basedOn w:val="Mono"/></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Middle"/></w:style><w:style w:type="paragraph" w:styleId="Override"><w:basedOn w:val="Child"/><w:rPr>${font("Arial")}</w:rPr></w:style></w:styles>`),
      "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
      "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
    });
    const expected: [string, string, string][] = ["header", "footer"].flatMap(kind => [
      [kind, "NamedChain", "Courier"], [kind, "Reset", "Times New Roman"], [kind, "Inherited", "Courier"],
      [kind, "Sans", "Arial"], [kind, "Restored", "Courier"], [kind, "StyleOverride", "Arial"],
      [kind, "Plain", "Times New Roman"], [kind, "Direct", "Courier"], [kind, "PlainAgain", "Times New Roman"]
    ] as [string, string, string][]);
    inspect(await convert(input, route), [...expected, ["body", "BODY marker", "Arial"], ["body", "MonoBody", "Courier"], ["body", "PlainBody", "Times New Roman"]]);
  });
}
