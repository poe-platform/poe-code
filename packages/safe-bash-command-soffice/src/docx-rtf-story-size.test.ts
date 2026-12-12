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
      actual.push([story, char, event.size]);
    }
    step = parser.next(value);
  }
  assert.deepEqual(actual, expected.flatMap(([kind, text, size]) => [...text].filter(char => char.trim()).map(char => [kind, char, size])));
}
for (const route of ["command", "file"] as const) {
  for (const kind of ["header", "footer"] as const) for (const formatting of ["direct", "inherited"]) {
    it(`preserves supplied ${kind} ${formatting} size as editable RTF (${route})`, async () => {
      // Recorded LibreOffice WASM 24.8.8, converter 2.7.2: both direct and
      // inherited size reopen at 18pt, with the body at 12pt.
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-size/docx-rtf-story-prop-next-${kind}-size-${formatting}.docx`, import.meta.url)));
      const output = await convert(input, route);
      inspect(output, [[kind, `${kind.toUpperCase()} marker`, 18], ["body", "BODY marker", 12]]);
      assert.ok(new TextDecoder().decode(output).includes(`\\${kind === "header" ? "headery" : "footery"}720`));
    });
  }
  it(`inherits story sizes through basedOn and scopes mixed run overrides (${route})`, async () => {
    // Actual converter 2.7.2 WASM reimport preserves 18pt inheritance,
    // 12pt resets and 9.5pt direct overrides in both stories.
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const run = (text: string, size?: number) => `<w:r>${size === undefined ? "" : `<w:rPr><w:sz w:val="${size * 2}"/></w:rPr>`}<w:t>${text}</w:t></w:r>`;
    const paragraph = (style: string, runs: string) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${runs}</w:p>`;
    const story = paragraph("Large", run("Named")) + paragraph("Child", run("Chain"))
      + paragraph("Child", run("Reset", 12) + run("Inherited") + run("Small", 9.5) + run("Restored"))
      + paragraph("Override", run("StyleOverride"))
      + paragraph("", run("Plain") + run("Direct", 18) + run("PlainAgain"));
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("", run("BODY marker", 12) + run("LargeBody", 18) + run("PlainBody", 12))}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
      "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Large"><w:rPr><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Middle"><w:basedOn w:val="Large"/></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Middle"/></w:style><w:style w:type="paragraph" w:styleId="Override"><w:basedOn w:val="Child"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style></w:styles>`),
      "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
      "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
    });
    const expected: [string, string, number][] = ["header", "footer"].flatMap(kind => [
      [kind, "NamedChain", 18], [kind, "Reset", 12], [kind, "Inherited", 18],
      [kind, "Small", 9.5], [kind, "Restored", 18], [kind, "StyleOverridePlain", 12],
      [kind, "Direct", 18], [kind, "PlainAgain", 12]
    ] as [string, string, number][]);
    inspect(await convert(input, route), [...expected, ["body", "BODY marker", 12], ["body", "LargeBody", 18], ["body", "PlainBody", 12]]);
  });
}
