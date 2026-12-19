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
function inspect(bytes: Uint8Array, expected: [string, string, boolean][]) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const actual: [string, string, boolean][] = [];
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
      assert.equal(event.size, 12);
      actual.push([story, char, event.italic]);
    }
    step = parser.next(value);
  }
  assert.deepEqual(actual, expected.flatMap(([kind, text, italic]) => [...text].filter(char => char.trim()).map(char => [kind, char, italic])));
}
{
  for (const kind of ["header", "footer"] as const) for (const italic of [false, true]) {
    it(`preserves supplied ${kind} italic=${italic} as editable RTF (command)`, async () => {
      // Recorded LibreOffice WASM 24.8.8, converter 2.7.2: italic selects
      // LiberationSans-Italic at 12pt; plain selects LiberationSans at 12pt.
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-italic/docx-rtf-${kind}-property-${italic ? "italic" : "plain"}.docx`, import.meta.url)));
      const output = await convert(input, "command");
      inspect(output, [[kind, `${kind.toUpperCase()} marker`, italic], ["body", "BODY marker", false]]);
      assert.ok(new TextDecoder().decode(output).includes(`\\${kind === "header" ? "headery" : "footery"}720`));
    });
  }
  it(`inherits story paragraph italics, resolves basedOn and scopes direct resets (command)`, async () => {
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const run = (text: string, properties = "") => `<w:r><w:rPr><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
    const paragraph = (style: string, runs: string) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${runs}</w:p>`;
    // Recorded converter 2.7.2 WASM reopen: named and basedOn italic styles
    // select the same 12pt italic face as direct formatting; i=0 is regular.
    // Within one basedOn chain, the nearest authored italic setting wins.
    const story = paragraph("Emphasis", run("Named")) + paragraph("Child", run("Chain"))
      + paragraph("Child", ["0", "false", "off"].map(off => run(off, `<w:i w:val="${off}"/>`) + run("Inherited")).join(""))
      + paragraph("", run("Plain") + run("Direct", "<w:i/>"))
      + paragraph("ExplicitItalicChild", run("StillItalic"));
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("BODY marker")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
      "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Emphasis"><w:rPr><w:i/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Middle"><w:basedOn w:val="Emphasis"/></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Middle"/></w:style><w:style w:type="paragraph" w:styleId="ExplicitItalicChild"><w:basedOn w:val="Emphasis"/><w:rPr><w:i/></w:rPr></w:style></w:styles>`),
      "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
      "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
    });
    const expected: [string, string, boolean][] = ["header", "footer"].flatMap(kind => [
      [kind, "NamedChain", true], [kind, "0", false], [kind, "Inherited", true],
      [kind, "false", false], [kind, "Inherited", true], [kind, "off", false], [kind, "Inherited", true],
      [kind, "Plain", false], [kind, "Direct", true], [kind, "StillItalic", true]
    ] as [string, string, boolean][]);
    inspect(await convert(input, "command"), [...expected, ["body", "BODY marker", false]]);
  });
  for (const off of ["0", "false", "off"]) it(`scopes mixed story italics and explicit ${off} without affecting the body (command)`, async () => {
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const run = (text: string, properties = "") => `<w:r><w:rPr><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
    const story = `<w:p>${run("Italic", "<w:i/>")}${run("Plain")}${run("On", '<w:i w:val="true"/>')}${run("Off", `<w:i w:val="${off}"/>`)}${run("Last", "<w:i/>")}</w:p><w:p>${run("Next")}</w:p>`;
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("BODY marker")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
      "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
      "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
    });
    const expected: [string, string, boolean][] = ["header", "footer"].flatMap(kind => [[kind, "Italic", true], [kind, "Plain", false], [kind, "On", true], [kind, "Off", false], [kind, "Last", true], [kind, "Next", false]] as [string, string, boolean][]);
    inspect(await convert(input, "command"), [...expected, ["body", "BODY marker", false]]);
  });
}
