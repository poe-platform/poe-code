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
  const actual: [string, string, boolean | "double"][] = [];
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
      actual.push([story, char, event.strike]);
    }
    step = parser.next(value);
  }
  assert.deepEqual(actual, expected.flatMap(([kind, text, strike]) => [...text].filter(char => char.trim()).map(char => [kind, char, strike])));
}
for (const route of ["command", "file"] as const) {
  for (const kind of ["header", "footer"] as const) for (const strike of [false, true]) {
    it(`preserves supplied ${kind} strike=${strike} as editable RTF (${route})`, async () => {
      // Recorded LibreOffice WASM 24.8.8, converter 2.7.2: single strike
      // adds a 0.6pt stroke 3.1pt above unchanged LiberationSans 12pt glyphs.
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-strike/docx-rtf-${kind}-property-${strike ? "strike" : "plain"}.docx`, import.meta.url)));
      const output = await convert(input, route);
      inspect(output, [[kind, `${kind.toUpperCase()} marker`, strike], ["body", "BODY marker", false]]);
      assert.ok(new TextDecoder().decode(output).includes(`\\${kind === "header" ? "headery" : "footery"}720`));
    });
  }
  for (const off of ["0", "false", "off"]) it(`scopes mixed story strikes and explicit ${off} without affecting the body (${route})`, async () => {
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const run = (text: string, properties = "") => `<w:r><w:rPr><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
    const story = `<w:p>${run("Struck", "<w:strike/>")}${run("Plain")}${run("On", '<w:strike w:val="true"/>')}${run("Off", `<w:strike w:val="${off}"/>`)}${run("NumericOn", '<w:strike w:val="1"/>')}${run("NumericOff", '<w:strike w:val="0"/>')}${run("Last", "<w:strike/>")}</w:p><w:p>${run("Next")}</w:p>`;
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("BODY marker")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
      "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
      "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
    });
    const expected: [string, string, boolean][] = ["header", "footer"].flatMap(kind => [[kind, "Struck", true], [kind, "Plain", false], [kind, "On", true], [kind, "Off", false], [kind, "NumericOn", true], [kind, "NumericOff", false], [kind, "Last", true], [kind, "Next", false]] as [string, string, boolean][]);
    inspect(await convert(input, route), [...expected, ["body", "BODY marker", false]]);
  });
}
