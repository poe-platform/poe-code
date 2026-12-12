import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position: number, alignment = "left") => `<w:tab w:val="${alignment}" w:pos="${position}"/>`;
const paragraph = (text: string, stops = "", style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:tabs>${stops}</w:tabs></w:pPr><w:r><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r></w:p>`;
function document(header: string, footer: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("Body\tStop", tab(3600))}${paragraph("Body\tDefault")}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${header}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${footer}</w:ftr>`),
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
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
    return await readFuseFile(fs, "/input.rtf");
  } finally {await fs.destroy();}
}
async function inspect(bytes: Uint8Array) {
  const paragraphs: {story: string; stops: {position: number; alignment: string}[]; text: string}[] = [], groups: string[] = [];
  let alignment = "left";
  let story = "body", current: typeof paragraphs[number] | undefined;
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") groups.push(story);
    if (token.kind === "close") story = groups.pop()!;
    if (token.kind === "byte" && current && token.byte !== 10 && token.byte !== 13) current.text += String.fromCharCode(token.byte);
    if (token.kind !== "control") continue;
    if (token.name === "header" || token.name === "footer") story = token.name;
    if (token.name === "pard") { current = {story, stops: [], text: ""}; alignment = "left"; }
    if (token.name === "tqc") alignment = "center";
    if (token.name === "tql") alignment = "left";
    if (token.name === "tx") { current!.stops.push({position: token.parameter!, alignment}); alignment = "left"; }
    if (token.name === "tab") current!.text += "\t";
    if (token.name === "par") { paragraphs.push(current!); current = undefined; }
  }
  return paragraphs;
}

for (const route of ["command", "file"] as const) {
  for (const kind of ["header", "footer"]) it(`retains the supplied ${kind} center tab as editable RTF (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-story-tabs-${kind}-center.docx`, import.meta.url)));
    const output = await convert(input, route);
    assert.deepEqual(await inspect(output), [
      {story: kind, stops: [{position: 2880, alignment: "center"}], text: "Left\tRight"},
      {story: "body", stops: [], text: "BODY marker"}
    ]);
    // Recorded LibreOffice WASM 24.8.8: the 144pt stop places the
    // visible text center at 234.1pt (Right spans 220.1..248.096pt). Keep the actual tab
    // instruction, so editing its text changes width without moving its center.
    const rtf = new TextDecoder().decode(output);
    assert.ok(rtf.includes("\\marglsxn1800"), rtf);
    const edited = await inspect(encode(rtf.replace("Right", "A much longer label")));
    assert.deepEqual(edited[0], {story: kind, stops: [{position: 2880, alignment: "center"}], text: "Left\tA much longer label"});
  });
  it(`inherits, overrides and clears center tabs without leaking between stops or paragraphs (${route})`, async () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(2880, "center")}${tab(4320)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
    const story = paragraph("Left\tRight\tLast", "", "Child")
      + paragraph("Left\tA much longer label", tab(2880, "center"))
      + paragraph("Override\tLeft", tab(2880), "Child")
      + paragraph("Clear\tLeft", tab(2880, "clear"), "Child")
      + paragraph("Reset\tDefault");
    const expected = ["header", "footer"].flatMap(story => [
      {story, stops: [{position: 2880, alignment: "center"}, {position: 4320, alignment: "left"}], text: "Left\tRight\tLast"},
      {story, stops: [{position: 2880, alignment: "center"}], text: "Left\tA much longer label"},
      {story, stops: [{position: 2880, alignment: "left"}, {position: 4320, alignment: "left"}], text: "Override\tLeft"},
      {story, stops: [{position: 4320, alignment: "left"}], text: "Clear\tLeft"},
      {story, stops: [], text: "Reset\tDefault"}
    ]);
    assert.deepEqual(await inspect(await convert(document(story, story, styles), route)), [...expected,
      {story: "body", stops: [{position: 3600, alignment: "left"}], text: "Body\tStop"},
      {story: "body", stops: [], text: "Body\tDefault"}
    ]);
  });
}
for (const styles of [
  `<w:docDefaults><w:pPrDefault><w:pPr><w:tabs>${tab(2880, "center")}</w:tabs></w:pPr></w:pPrDefault></w:docDefaults>`,
  `<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:pPr><w:tabs>${tab(2880, "center")}</w:tabs></w:pPr></w:style>`,
  `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1440, "center")}${tab(2880, "center")}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:basedOn w:val="Base"/><w:pPr><w:tabs>${tab(1440, "clear")}</w:tabs></w:pPr></w:style>`
]) it("retains default center tabs and honors the nearest clear", async () => {
  const output = await convert(document(paragraph("Left\tRight"), paragraph("Reset\tDefault", tab(2880, "clear")), styles), "command");
  assert.deepEqual((await inspect(output)).filter(part => part.story !== "body"), [
    {story: "header", stops: [{position: 2880, alignment: "center"}], text: "Left\tRight"},
    {story: "footer", stops: [], text: "Reset\tDefault"}
  ]);
});

for (const failure of ["output limit", "cancel publication", "too many stops"] as const) it(`preserves centered-tab source and existing output on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    const input = document(paragraph("Left\tRight", Array.from({length: failure === "too many stops" ? 65 : 1}, (_, index) => tab(1440 + index, "center")).join("")), "");
    const previous = encode("previous RTF");
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
    const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel publication") await assert.rejects(operation, {name: "AbortError"});
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  } finally {await backing.destroy();}
});
