import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";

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
for (const kind of ["header", "footer"] as const) for (const size of [8, 11, 24, 36]) {
  it(`retains ${kind} paragraph style ${size}pt separately from explicit Arial 12pt runs`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-paragraph-style/${kind}-${size}.docx`, import.meta.url)));
    const bytes = await convert(input, "command"), output = new TextDecoder().decode(bytes);
    const stylesheet = output.slice(output.indexOf("{\\stylesheet"), output.indexOf("\\sectd"));
    assert.ok(stylesheet.includes(`\\fs${size * 2} `), stylesheet);
    const story = output.slice(output.indexOf(`{\\${kind} `));
    const paragraph = story.slice(story.indexOf("\\pard\\plain\\s"));
    assert.ok(paragraph.startsWith("\\pard\\plain\\s"), paragraph);
    inspect(bytes, [[kind, `${kind.toUpperCase()} marker`, 12], ["body", "BODY marker", 12]]);
  });
}

for (const rule of ["auto", "exact"] as const) for (const markSize of [8, 12, 24, 36]) {
  it(`keeps inherited story styles independent of ${markSize}pt paragraph marks (${rule})`, async () => {
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const encode = (text: string) => new TextEncoder().encode(text);
    const paragraph = (style: string, text: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/><w:spacing w:line="${rule === "auto" ? 240 : 480}" w:lineRule="${rule}"/><w:rPr><w:sz w:val="${markSize * 2}"/></w:rPr></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b w:val="0"/><w:i w:val="0"/><w:kern w:val="0"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("", "Body")}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
      "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="72"/><w:b/><w:i/><w:kern w:val="2"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Override"><w:basedOn w:val="Child"/><w:rPr><w:sz w:val="16"/></w:rPr></w:style></w:styles>`),
      "word/header.xml": encode(`<w:hdr ${ns}>${paragraph("Child", "Header")}</w:hdr>`),
      "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph("Override", "Footer")}${paragraph("Child", "Restored")}</w:ftr>`)
    });
    const bytes = await convert(input, "file"), output = new TextDecoder().decode(bytes);
    // The style-only family must be declared before the stylesheet; the explicit
    // Arial runs and body must not inherit its font, emphasis or automatic kerning.
    assert.ok(output.indexOf("Courier New;") < output.indexOf("{\\stylesheet"), output);
    for (const [id, size] of [[2, 36], [3, 8], [4, 36]]) {
      const entry = output.slice(output.indexOf(`{\\s${id}\\f`));
      assert.ok(entry.slice(0, entry.indexOf("}")).includes(`\\fs${size! * 2}\\b\\i `), output);
      const selected = output.slice(output.indexOf(`\\pard\\plain\\s${id}\\ql`));
      assert.ok(selected.slice(0, selected.indexOf(" {")).includes(rule === "auto" ? "\\sl240\\slmult1" : "\\sl-480\\slmult0"), output);
    }
    inspect(bytes, [["header", "Header", 12], ["footer", "FooterRestored", 12], ["body", "Body", 12]]);
    assert.ok(output.includes("{\\plain\\kerning0\\cf0\\f1\\fs24\\expndtw0 Header}"), output);
  });
}
