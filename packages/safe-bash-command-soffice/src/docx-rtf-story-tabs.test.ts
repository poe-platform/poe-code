import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position: number, alignment = "left", leader = "none") => `<w:tab w:val="${alignment}" w:pos="${position}" w:leader="${leader}"/>`;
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
  const paragraphs: {story: string; stops: (number | {position: number; alignment: "right"})[]; decimalStops?: number[]; dottedStops?: number[]; underlineStops?: number[]; text: string}[] = [], groups: string[] = [];
  let decimal = false, dotted = false, underline = false;
  let tabAlignment = "left";
  let story = "body", current: typeof paragraphs[number] | undefined;
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") groups.push(story);
    if (token.kind === "close") story = groups.pop()!;
    if (token.kind === "byte" && current && token.byte !== 10 && token.byte !== 13) current.text += String.fromCharCode(token.byte);
    if (token.kind !== "control") continue;
    if (token.name === "header" || token.name === "footer") story = token.name;
    if (token.name === "pard") { current = {story, stops: [], text: ""}; tabAlignment = "left"; decimal = false; dotted = false; underline = false; }
    if (token.name === "tqr") tabAlignment = "right";
    if (token.name === "tql") tabAlignment = "left";
    if (token.name === "tldot") dotted = true;
    if (token.name === "tlul") underline = true;
    if (token.name === "tqdec") decimal = true;
    if (token.name === "tx") {
      current!.stops.push(tabAlignment === "right" ? {position: token.parameter!, alignment: "right"} : token.parameter!);
      tabAlignment = "left";
      if (decimal) (current!.decimalStops ??= []).push(token.parameter!);
      if (dotted) (current!.dottedStops ??= []).push(token.parameter!);
      if (underline) (current!.underlineStops ??= []).push(token.parameter!);
      decimal = false; dotted = false; underline = false;
    }
    if (token.name === "tab") current!.text += "\t";
    if (token.name === "par") { paragraphs.push(current!); current = undefined; }
  }
  return paragraphs;
}
for (const route of ["command", "file"] as const) {
  for (const kind of ["header", "footer"]) for (const name of ["default", "left72", "left144", "inherited144"]) {
    it(`preserves supplied ${kind} ${name} editable tab stops (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-${kind}-tab-stop-${name}.docx`, import.meta.url)));
      // Recorded converter 2.7.2 / LibreOffice WASM 24.8.8 reimport:
      // Left X90.1pt; Right X126.1 (default), 162.1 (72pt), 234.1 (144pt).
      assert.deepEqual(await inspect(await convert(input, route)), [
        {story: kind, stops: name === "default" ? [] : [name === "left72" ? 1440 : 2880], text: "Left\tRight"},
        {story: "body", stops: [], text: "BODY marker"}
      ]);
    });
  }
  it(`merges inherited stops, clears direct overrides and resets adjacent stories and body (${route})`, async () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1441)}${tab(2883)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
    const header = paragraph("First\tSecond\tThird", "", "Child")
      + paragraph("Reset\tDefault")
      + paragraph("Changed\tStop", tab(1441, "clear") + tab(2160), "Child")
      + paragraph("Cleared\tDefault", tab(1441, "clear") + tab(2883, "clear"), "Child");
    const footer = paragraph("Footer\tDefault") + paragraph("Footer\tOwn", tab(1800));
    assert.deepEqual(await inspect(await convert(document(header, footer, styles), route)), [
      {story: "header", stops: [1441, 2883], text: "First\tSecond\tThird"},
      {story: "header", stops: [], text: "Reset\tDefault"},
      {story: "header", stops: [2160, 2883], text: "Changed\tStop"},
      {story: "header", stops: [], text: "Cleared\tDefault"},
      {story: "footer", stops: [], text: "Footer\tDefault"},
      {story: "footer", stops: [1800], text: "Footer\tOwn"},
      {story: "body", stops: [3600], text: "Body\tStop"},
      {story: "body", stops: [], text: "Body\tDefault"}
    ]);
  });
}
for (const [name, styles, expected] of [
  ["right document defaults", `<w:docDefaults><w:pPrDefault><w:pPr><w:tabs>${tab(1440, "right")}</w:tabs></w:pPr></w:pPrDefault></w:docDefaults>`, [{position: 1440, alignment: "right"}]],
  ["right default paragraph style", `<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:pPr><w:tabs>${tab(2880, "right")}</w:tabs></w:pPr></w:style>`, [{position: 2880, alignment: "right"}]],
  ["document defaults", `<w:docDefaults><w:pPrDefault><w:pPr><w:tabs>${tab(1440)}</w:tabs></w:pPr></w:pPrDefault></w:docDefaults>`, [1440]],
  ["default paragraph style", `<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:pPr><w:tabs>${tab(2880)}</w:tabs></w:pPr></w:style>`, [2880]],
  ["nearest style clear", `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1440)}${tab(2880)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:basedOn w:val="Base"/><w:pPr><w:tabs>${tab(1440, "clear")}</w:tabs></w:pPr></w:style>`, [2880]]
] as const) it(`resolves ${name} independently for story paragraphs`, async () => {
  const input = document(paragraph("Left\tRight"), paragraph("Footer\tOwn", tab(1440, "clear") + tab(2880, "clear") + tab(2160)), styles);
  const paragraphs = await inspect(await convert(input, "command"));
  assert.deepEqual(paragraphs.filter(part => part.story !== "body"), [
    {story: "header", stops: expected, text: "Left\tRight"},
    {story: "footer", stops: [2160], text: "Footer\tOwn"}
  ]);
});
it("ignores historical paragraph tab stops", async () => {
  const header = paragraph("Left\tRight", tab(1440)).replace("</w:pPr>", `<w:pPrChange><w:pPr><w:tabs>${tab(2880)}</w:tabs></w:pPr></w:pPrChange></w:pPr>`);
  const paragraphs = await inspect(await convert(document(header, ""), "command"));
  assert.deepEqual(paragraphs[0], {story: "header", stops: [1440], text: "Left\tRight"});
});
for (const [alignment, leader] of [["left", "none"], ["right", "none"], ["decimal", "none"], ["left", "underscore"], ["left", "heavy"]] as const) for (const failure of ["output limit", "cancel publication", "too many stops"] as const) it(`preserves ${alignment}-tabbed ${leader} source and existing output on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    const input = document(paragraph("Left\tRight", Array.from({length: failure === "too many stops" ? 65 : 1}, (_, index) => tab(1440 + index, alignment, leader)).join("")), "");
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

for (const route of ["command", "file"] as const) for (const kind of ["header", "footer"]) {
  it(`retains the supplied decimal anchor in ${kind} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-story-tabs-${kind}-decimal.docx`, import.meta.url)));
    // Recorded LibreOffice WASM reimport places the decimal at 90.1 + 144 = 234.1pt.
    const paragraphs = await inspect(await convert(input, route));
    assert.deepEqual(paragraphs.find(part => part.story === kind),
      {story: kind, stops: [2880], decimalStops: [2880], text: "Left\t123.45"});
  });
  it(`keeps decimal tabs editable across inheritance, overrides and resets in ${kind} (${route})`, async () => {
    const styles = `<w:docDefaults><w:pPrDefault><w:pPr><w:tabs>${tab(2880, "decimal")}</w:tabs></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(2880, "left")}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:pPr><w:tabs>${tab(2880, "decimal")}</w:tabs></w:pPr></w:style>`;
    const story = paragraph("A\t123.45", tab(2880, "decimal"), "Base")
      + paragraph("B\t1.23456", "", "Child") + paragraph("C\t12345.6")
      + paragraph("D\t123,45", "", "Child")
      + paragraph("E\tLeft", tab(2880), "Child")
      + paragraph("F\tDefault", tab(2880, "clear"), "Child")
      + paragraph("G\tDecimal\tLeft", tab(4320));
    const paragraphs = (await inspect(await convert(document(kind === "header" ? story : "", kind === "footer" ? story : "", styles), route))).filter(part => part.story === kind);
    assert.deepEqual(paragraphs, [
      ...["A\t123.45", "B\t1.23456", "C\t12345.6", "D\t123,45"].map(text => ({story: kind, stops: [2880], decimalStops: [2880], text})),
      {story: kind, stops: [2880], text: "E\tLeft"},
      {story: kind, stops: [], text: "F\tDefault"},
      {story: kind, stops: [2880, 4320], decimalStops: [2880], text: "G\tDecimal\tLeft"}
    ]);
  });
}

for (const route of ["command", "file"] as const) for (const kind of ["header", "footer"] as const) {
  it(`preserves supplied editable right tab in ${kind} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-story-tabs-${kind}-right.docx`, import.meta.url)));
    // Recorded LibreOffice WASM 24.8.8 RTF reimport: Right ends at 234.096pt;
    // editable DOCX retains w:val="right", w:pos="2880" (144pt from X90.1).
    assert.deepEqual(await inspect(await convert(input, route)), [
      {story: kind, stops: [{position: 2880, alignment: "right"}], text: "Left\tRight"},
      {story: "body", stops: [], text: "BODY marker"}
    ]);
  });
  it(`retains right anchors for changed text, inheritance, overrides and resets in ${kind} (${route})`, async () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(2880, "right")}${tab(4320)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
    const story = paragraph("Left\tRight", tab(2880, "right"))
      + paragraph("Left\tLonger following text", "", "Child")
      + paragraph("Left\tR", "", "Child")
      + paragraph("Left\tDefault")
      + paragraph("Left\tCleared", tab(2880, "clear"), "Child")
      + paragraph("Left\tOverride", tab(2880), "Child");
    const paragraphs = await inspect(await convert(document(kind === "header" ? story : "", kind === "footer" ? story : "", styles), route));
    assert.deepEqual(paragraphs, [
      {story: kind, stops: [{position: 2880, alignment: "right"}], text: "Left\tRight"},
      {story: kind, stops: [{position: 2880, alignment: "right"}, 4320], text: "Left\tLonger following text"},
      {story: kind, stops: [{position: 2880, alignment: "right"}, 4320], text: "Left\tR"},
      {story: kind, stops: [], text: "Left\tDefault"},
      {story: kind, stops: [4320], text: "Left\tCleared"},
      {story: kind, stops: [2880, 4320], text: "Left\tOverride"},
      {story: "body", stops: [3600], text: "Body\tStop"},
      {story: "body", stops: [], text: "Body\tDefault"}
    ]);
  });
}

for (const route of ["command", "file"] as const) for (const kind of ["header", "footer"]) {
  it(`preserves supplied editable dotted leaders in ${kind} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-story-tabs-${kind}-dots.docx`, import.meta.url)));
    // Recorded LibreOffice WASM uses tldot/tx2880: Right X234.1pt, 37 generated dots.
    assert.deepEqual((await inspect(await convert(input, route))).find(part => part.story === kind),
      {story: kind, stops: [2880], dottedStops: [2880], text: "Left\tRight"});
  });
  it(`resolves dotted leader inheritance, resets and edited stops in ${kind} (${route})`, async () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(2880, "left", "dot")}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
    const story = paragraph("Left\tRight", "", "Child")
      + paragraph("Reset\tRight", tab(2880), "Child")
      + paragraph("Adjacent\tDefault")
      + paragraph("Longer text\tMoved", tab(2880, "clear") + tab(3600, "left", "dot"), "Child")
      + paragraph("Dots\tPlain\tEnd", tab(2880, "left", "dot") + tab(4320));
    const parts = await inspect(await convert(document(kind === "header" ? story : "", kind === "footer" ? story : "", styles), route));
    assert.deepEqual(parts.filter(part => part.story === kind), [
      {story: kind, stops: [2880], dottedStops: [2880], text: "Left\tRight"},
      {story: kind, stops: [2880], text: "Reset\tRight"},
      {story: kind, stops: [], text: "Adjacent\tDefault"},
      {story: kind, stops: [3600], dottedStops: [3600], text: "Longer text\tMoved"},
      {story: kind, stops: [2880, 4320], dottedStops: [2880], text: "Dots\tPlain\tEnd"}
    ]);
    assert.ok(parts.filter(part => part.story === "body").every(part => !part.dottedStops));
  });
}

for (const route of ["command", "file"] as const) for (const kind of ["header", "footer"]) for (const leader of ["underscore", "heavy"]) {
  it(`preserves supplied editable ${leader} leaders in ${kind} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/rtf-tab-leader-next-${kind}-${leader}.docx`, import.meta.url)));
    // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: both leaders use
    // tlul/tx2880, regenerating 19 underscores with Right anchored at X234.1pt.
    assert.deepEqual(await inspect(await convert(input, route)), [
      {story: kind, stops: [2880], underlineStops: [2880], text: "Left\tRight"},
      {story: "body", stops: [], text: "BODY marker"}
    ]);
  });
  it(`resolves ${leader} inheritance, none resets and edited stops in ${kind} (${route})`, async () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(2880, "left", leader)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
    const story = paragraph("Left\tRight", "", "Child")
      + paragraph("Reset\tRight", tab(2880), "Child")
      + paragraph("Adjacent\tDefault")
      + paragraph("Longer text\tMoved", tab(2880, "clear") + tab(4320, "left", leader), "Child")
      + paragraph("Underline\tDots\tPlain\tEnd", tab(2880, "left", leader) + tab(4320, "left", "dot") + tab(5760))
      + paragraph("Left\tRight", tab(2880, "right", leader));
    const parts = await inspect(await convert(document(kind === "header" ? story : "", kind === "footer" ? story : "", styles), route));
    assert.deepEqual(parts.filter(part => part.story === kind), [
      {story: kind, stops: [2880], underlineStops: [2880], text: "Left\tRight"},
      {story: kind, stops: [2880], text: "Reset\tRight"},
      {story: kind, stops: [], text: "Adjacent\tDefault"},
      {story: kind, stops: [4320], underlineStops: [4320], text: "Longer text\tMoved"},
      {story: kind, stops: [2880, 4320, 5760], underlineStops: [2880], dottedStops: [4320], text: "Underline\tDots\tPlain\tEnd"},
      {story: kind, stops: [{position: 2880, alignment: "right"}], underlineStops: [2880], text: "Left\tRight"}
    ]);
    assert.ok(parts.filter(part => part.story === "body").every(part => !part.underlineStops && !part.dottedStops));
  });
}
