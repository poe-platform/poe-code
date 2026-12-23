import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const style = (id: string, kern?: number, base = "", type = "paragraph", fallback = false) =>
  `<w:style w:type="${type}" w:styleId="${id}"${fallback ? ' w:default="1"' : ""}>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${kern === undefined ? "" : `<w:kern w:val="${kern}"/>`}</w:rPr></w:style>`;
const defaults = '<w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="96"/></w:rPr></w:rPrDefault></w:docDefaults>';
function document(story: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("BODY", '<w:kern w:val="0"/>')}${run("ON", '<w:kern w:val="96"/>')}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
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
function inspect(bytes: Uint8Array, expected: [string, string, boolean, number][]) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const actual: [string, string, boolean, number][] = [];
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
      assert.equal(event.font, 1);
      actual.push([story, char, event.autoKerning, event.size]);
    }
    step = parser.next(value);
  }
  assert.ok(new TextDecoder().decode(bytes).includes("Arial;"));
  assert.deepEqual(actual, expected.flatMap(([kind, text, enabled, size]) => [...text].filter(char => char.trim()).map(char => [kind, char, enabled, size])));
}
{
  for (const kind of ["header", "footer"] as const) for (const [name, enabled] of [["omitted", false], ["off", false], ["on", true], ["high", true]] as const) {
    it(`preserves supplied ${kind} automatic kerning ${name} (command)`, async () => {
      // Recorded LibreOffice WASM 24.8.8, converter 2.7.2: 24pt Arial,
      // second V x=106.084 / final o x=288.532 when off, 104.332 / 273.700 when on.
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-kerning/docx-rtf-${kind}-kern-inherit-${name}.docx`, import.meta.url)));
      inspect(await convert(input, "command"), [[kind, "AVATAR To WA Yo", enabled, 24], ["body", "BODY marker", false, 12]]);
    });
  }
}
for (const [label, definitions, paragraph, properties, surrounding, target] of [
  ["mixed direct", "", "", '<w:kern w:val="0"/>', true, false],
  ["empty run defaults", '<w:docDefaults><w:rPrDefault/></w:docDefaults>', "", '<w:kern w:val="96"/>', false, true],
  ["document defaults", defaults, "", "", true, true],
  ["default paragraph", style("Normal", 96, "", "paragraph", true), "", "", true, true],
  ["paragraph basedOn", style("Base", 96) + style("Child", undefined, "Base"), "Child", "", true, true],
  ["nearest paragraph off", style("Base", 96) + style("Child", 0, "Base"), "Child", "", false, false],
  ["character basedOn", style("Base", 0, "", "character") + style("Child", undefined, "Base", "character"), "", '<w:rStyle w:val="Child"/>', true, false],
  ["character off", defaults + style("Base", 96, "", "character") + style("Child", 0, "Base", "character"), "", '<w:rStyle w:val="Child"/>', true, false],
  ["direct reset", defaults + style("Character", 96, "", "character"), "", '<w:rStyle w:val="Character"/><w:kern w:val="0"/>', true, false],
  ["revision history", "", "", '<w:kern w:val="0"/><w:rPrChange><w:rPr><w:kern w:val="96"/></w:rPr></w:rPrChange>', true, false]
] as const) it(`preserves ${label} kerning and adjacent runs in both stories`, async () => {
  const story = `<w:p><w:pPr>${paragraph ? `<w:pStyle w:val="${paragraph}"/>` : ""}</w:pPr>${run("Before")}${run("Target", properties)}${run("After")}</w:p>`;
  const expected: [string, string, boolean, number][] = ["header", "footer"].flatMap(kind => [[kind, "Before", surrounding, 24], [kind, "Target", target, 24], [kind, "After", surrounding, 24]] as [string, string, boolean, number][]);
  inspect(await convert(document(story, definitions), "command"), [...expected, ["body", "BODY", false, 24], ["body", "ON", true, 24]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps source and existing output on story kerning ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    const input = document(`<w:p>${run("AVATAR To WA Yo", '<w:kern w:val="96"/>')}</w:p>`), previous = encode("existing output");
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
    const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  } finally {await fs.destroy();}
});
