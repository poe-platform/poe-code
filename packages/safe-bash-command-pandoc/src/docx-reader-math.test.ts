import {parseDocumentXml} from "safe-bash-docx-engine";
import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {createCompressionCodec} from "@poe-code/compression";
import {createZipCodec, type ZipLimits} from "@poe-code/office-package/zip";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts/io";
import {convert, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";
import {ExecutionContext} from "./execution.js";
import {readDocxMath} from "./docx-math.js";

const input = readFileSync(new URL("./fixtures/omml-equations.docx", import.meta.url));
const encode = (text: string) => new TextEncoder().encode(text);
const mathNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const equation = (body: string) => `<m:oMath>${body}</m:oMath>`;
// Braces around a single identifier or digit do not change a TeX operand.
const mathSemantics = (blocks: unknown): unknown => JSON.parse(JSON.stringify(blocks, (_key, value) =>
  value?.t === "Math" ? {...value, c: [value.c[0], value.c[1].replace(/\{([\p{L}\p{N}])\}/gu, "$1")]} : value));
async function archive(body: string, strict = false) {
  const entries = readZipArchiveEntries(input);
  entries.set("word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="${mathNamespace}"><w:body>${body}</w:body></w:document>`));
  if (strict) for (const [name, bytes] of entries) entries.set(name, encode(new TextDecoder().decode(bytes)
    .replaceAll("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main")
    .replaceAll("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships")
    .replaceAll(mathNamespace, "http://purl.oclc.org/ooxml/officeDocument/math")));
  const limits: ZipLimits = {maxArchiveBytes: 1e6, maxEntryBytes: 1e6, maxTotalBytes: 1e6, maxMembers: 100,
    maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 65535, maxTextBytes: 65535, chunkSize: 4096};
  const signal = new AbortController().signal;
  const codec = createZipCodec({compression: createCompressionCodec(), yieldTurn: async () => {}, fail(message) {throw new Error(message);}});
  return codec.writeZipArchive({entries: await Promise.all([...entries].map(([name, bytes]) => codec.makeZipEntry(name, bytes,
    {modified: new Date("2000-01-01T00:00:00Z"), mode: 0o644, directory: false, symlink: false, compression: "store"}, limits, signal))), comment: new Uint8Array()}, limits, signal);
}

it("preserves inline superscripts, display fractions and all surrounding prose from DOCX", async () => {
  const original = Uint8Array.from(input);
  const document = await readDocument({bytes: input}, {from: "docx"}, {});
  expect(mathSemantics(document.blocks)).toEqual([
    {t: "Para", c: [{t: "Str", c: "Scientific"}, {t: "Space"}, {t: "Str", c: "notes"}]},
    {t: "Para", c: [
      {t: "Str", c: "Energy:"}, {t: "Space"}, {t: "Math", c: ["InlineMath", "E=mc^2"]},
      {t: "Space"}, {t: "Str", c: "in"}, {t: "Space"}, {t: "Str", c: "SI"}, {t: "Space"}, {t: "Str", c: "units."}
    ]},
    {t: "Para", c: [{t: "Math", c: ["DisplayMath", String.raw`\frac{x+1}{y-1}`]}]},
    {t: "Para", c: [{t: "Str", c: "End"}, {t: "Space"}, {t: "Str", c: "of"}, {t: "Space"}, {t: "Str", c: "notes."}]}
  ]);
  const json = await convert([{bytes: input}], {from: "docx", to: "json", failIfWarnings: true}, {});
  expect(json.diagnostics).toEqual([]);
  expect(Uint8Array.from(input)).toEqual(original);
});

it.each(["json", "markdown", "html"])("imports equations through the public CLI to %s without changing the input", async to => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["/input.docx", "-t", to, ...(to === "html" ? [] : ["--fail-if-warnings"])],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  expect(result.exitCode).toBe(0);
  if (to === "json") {
    const blocks = mathSemantics(JSON.parse(stdout).blocks) as {c: unknown[]}[];
    expect(blocks[1]!.c[2]).toEqual({t: "Math", c: [{t: "InlineMath"}, "E=mc^2"]});
    expect(blocks[2]!.c[0]).toEqual({t: "Math", c: [{t: "DisplayMath"}, String.raw`\frac{x+1}{y-1}`]});
  } else expect(stdout).toContain(String.raw`\frac{x+1}{y-1}`);
  if (to !== "html") expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(input));
});

it.each([false, true])("uses namespace identities, escapes TeX metacharacters, and keeps equations inside hyperlinks (strict=%s)", async strict => {
  const source = `<w:p><w:hyperlink w:anchor="target">${equation(run("a_b%{c}&#92;^~&amp;#$"))}</w:hyperlink></w:p>`;
  const bytes = await archive(source.replaceAll("m:", "q:").replace("<q:oMath>", `<q:oMath xmlns:q="${mathNamespace}">`), strict);
  const doc = await readDocument({bytes}, {from: "docx"}, {});
  expect(doc.blocks).toEqual([{t: "Para", c: [{t: "Link", c: [["", [], []], [
    {t: "Math", c: ["InlineMath", String.raw`a\_b\%\{c\}\backslash{}\textasciicircum{}\textasciitilde{}\&\#\$`]}
  ], ["#target", ""]]}]}]);
});

it.each(["markdown", "html"])("preserves equations through DOCX to JSON to %s", async to => {
  const json = await convert([{bytes: input}], {from: "docx", to: "json"}, {});
  if (json.kind !== "text") throw new Error("Expected JSON");
  const result = await convert([{bytes: encode(json.text)}], {from: "json", to}, {});
  if (result.kind !== "text") throw new Error("Expected text");
  for (const prose of ["Scientific notes", "in SI units.", "End of notes."]) expect(result.text.split(prose)).toHaveLength(2);
  if (to === "markdown") {
    expect((await readDocument({bytes: encode(result.text)}, {from: "markdown"}, {})).blocks)
      .toEqual((await readDocument({bytes: input}, {from: "docx"}, {})).blocks);
  } else {
    expect(result.text).toContain('class="math inline"');
    expect(result.text).toContain("<sup>2</sup>");
    // HTML's existing fraction fallback retains unambiguous TeX and diagnoses presentation loss.
    expect(result.text).toContain(String.raw`<span class="math display">$$\frac{x+1}{y-1}$$</span>`);
  }
});

it("keeps nested and combined scripts, multiple display equations, and table-cell order", async () => {
  const script = `<m:sSubSup><m:e>${run("ab")}</m:e><m:sub>${run("i")}</m:sub><m:sup><m:sSup><m:e>${run("x")}</m:e><m:sup>${run("2")}</m:sup></m:sSup></m:sup></m:sSubSup>`;
  const body = `<w:tbl><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t xml:space="preserve">Before  </w:t></w:r>${equation(script)}<w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p><w:p><m:oMathPara>${equation(run("x"))}${equation(`<m:sSub><m:e>${run("y")}</m:e><m:sub>${run("j")}</m:sub></m:sSub>`)}</m:oMathPara></w:p></w:tc></w:tr></w:tbl>`;
  const doc = await readDocument({bytes: await archive(body)}, {from: "docx"}, {});
  const table = doc.blocks[0];
  if (table?.t !== "Table") throw new Error("Expected table");
  expect(table.c[4][0]![3][0]![1][0]![4]).toEqual([
    {t: "Para", c: [{t: "Str", c: "Before"}, {t: "Space"}, {t: "Space"}, {t: "Math", c: ["InlineMath", "{ab}_{i}^{{x}^{2}}"]}, {t: "Space"}, {t: "Str", c: "after"}]},
    {t: "Para", c: [{t: "Math", c: ["DisplayMath", "x"]}, {t: "Math", c: ["DisplayMath", "{y}_{j}"]}]}
  ]);
});

// OMML operand semantics from ECMA-376: rad, m/mr, d, nary, eqArr,
// acc, bar, limLow/limUpp, func and sPre map to the corresponding TeX constructs.
const extendedMath = [
  [`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${run("x")}</m:e></m:rad>`, String.raw`\sqrt{x}`],
  [`<m:rad><m:deg>${run("3")}</m:deg><m:e>${run("x")}</m:e></m:rad>`, String.raw`\sqrt[{3}]{x}`],
  [`<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr><m:e><m:m><m:mr><m:e>${run("a")}</m:e><m:e>${run("b")}</m:e></m:mr><m:mr><m:e>${run("c")}</m:e><m:e>${run("d")}</m:e></m:mr></m:m></m:e></m:d>`, String.raw`\left[\begin{matrix}a & b \\ c & d\end{matrix}\right]`],
  [`<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/></m:naryPr><m:sub>${run("i=1")}</m:sub><m:sup>${run("n")}</m:sup><m:e>${run("x")}</m:e></m:nary>`, String.raw`\sum\limits_{i=1}^{n}{x}`],
  [`<m:eqArr><m:e>${run("a=b")}</m:e><m:e>${run("c=d")}</m:e></m:eqArr>`, String.raw`\begin{gathered}a=b \\ c=d\end{gathered}`],
  [`<m:acc><m:accPr><m:chr m:val="̂"/></m:accPr><m:e>${run("x")}</m:e></m:acc>`, String.raw`\hat{x}`],
  [`<m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e>${run("x")}</m:e></m:bar>`, String.raw`\underline{x}`],
  [`<m:limLow><m:e>${run("lim")}</m:e><m:lim>${run("x→0")}</m:lim></m:limLow>`, String.raw`\underset{x→0}{lim}`],
  [`<m:limUpp><m:e>${run("x")}</m:e><m:lim>${run("n")}</m:lim></m:limUpp>`, String.raw`\overset{n}{x}`],
  [`<m:func><m:fName>${run("sin")}</m:fName><m:e>${run("x")}</m:e></m:func>`, String.raw`\operatorname{sin}{x}`],
  [`<m:sPre><m:sub>${run("i")}</m:sub><m:sup>${run("j")}</m:sup><m:e>${run("x")}</m:e></m:sPre>`, String.raw`{}_{i}^{j}{x}`],
  [`<m:groupChr><m:groupChrPr><m:chr m:val="⏞"/><m:pos m:val="top"/></m:groupChrPr><m:e>${run("a+b")}</m:e></m:groupChr>`, String.raw`\overbrace{a+b}`],
  [`<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>${run("a")}</m:num><m:den>${run("b")}</m:den></m:f>`, String.raw`\genfrac{}{}{0pt}{}{a}{b}`],
  [`<m:rad><m:radPr><m:degHide m:val="false"/></m:radPr><m:deg>${run("n]m")}</m:deg><m:e>${run("x")}</m:e></m:rad>`, String.raw`\sqrt[{n]m}]{x}`],
  [`<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e>${run("x")}</m:e><m:e>${run("y")}</m:e></m:d>`, String.raw`\left\{x\middle|y\right.`],
  [`<m:nary><m:naryPr><m:subHide/><m:supHide m:val="on"/></m:naryPr><m:sub/><m:sup/><m:e>${run("x")}</m:e></m:nary>`, String.raw`\int\nolimits{x}`],
  [`<m:acc><m:e>${run("x")}</m:e></m:acc>`, String.raw`\hat{x}`],
  [`<m:bar><m:e>${run("x")}</m:e></m:bar>`, String.raw`\underline{x}`],
  [`<m:groupChr><m:e>${run("a+b")}</m:e></m:groupChr>`, String.raw`\underbrace{a+b}`],
  [`<m:m><m:mPr><m:baseJc m:val="center"/><m:mcs><m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs></m:mPr><m:mr><m:e>${run("x")}</m:e></m:mr></m:m>`, String.raw`\begin{matrix}x\end{matrix}`]
] as const;

it.each(extendedMath)("imports structured Office Math without loss: %s", async (source, tex) => {
  const bytes = await archive(`<w:p>${equation(source)}</w:p>`);
  const result = await convert([{bytes}], {from: "docx", to: "json", failIfWarnings: true}, {});
  expect(result.diagnostics).toEqual([]);
  if (result.kind !== "text") throw new Error("Expected JSON");
  expect(JSON.parse(result.text).blocks).toEqual([{t: "Para", c: [{t: "Math", c: [{t: "InlineMath"}, tex]}]}]);
});

it.each([
  [false, "", "nolimits"],
  [true, "", "limits"],
  [false, "<m:limLoc/>", "limits"],
  [true, "<m:limLoc/>", "limits"],
  [false, '<m:limLoc m:val="subSup"/>', "nolimits"],
  [true, '<m:limLoc m:val="subSup"/>', "nolimits"],
  [false, '<m:limLoc m:val="undOvr"/>', "limits"],
  [true, '<m:limLoc m:val="undOvr"/>', "limits"]
] as const)("preserves n-ary limit placement (display=%s, property=%s)", async (display, property, placement) => {
  const math = equation(`<m:nary><m:naryPr><m:chr m:val="∑"/>${property}</m:naryPr><m:sub>${run("i=1")}</m:sub><m:sup>${run("n")}</m:sup><m:e>${run("i")}</m:e></m:nary>`);
  const bytes = await archive(`<w:p><w:r><w:t>Before</w:t></w:r>${display ? `<m:oMathPara>${math}</m:oMathPara>` : math}<w:r><w:t>after</w:t></w:r></w:p>`);
  const result = await convert([{bytes}], {from: "docx", to: "json", failIfWarnings: true}, {});
  expect(result.diagnostics).toEqual([]);
  if (result.kind !== "text") throw new Error("Expected JSON");
  expect(JSON.parse(result.text).blocks).toEqual([{t: "Para", c: [
    {t: "Str", c: "Before"},
    {t: "Math", c: [{t: display ? "DisplayMath" : "InlineMath"}, `\\sum\\${placement}_{i=1}^{n}{i}`]},
    {t: "Str", c: "after"}
  ]}]);
});

it("imports nested radicals and matrices through the command without changing the input", async () => {
  const source = `<m:rad><m:deg/><m:e>${extendedMath[2][0]}</m:e></m:rad>`;
  const bytes = await archive(`<w:p>${equation(source)}</w:p>`, true);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stdout = "", stderr = "";
  const status = await createPandocCommand().execute({command: "pandoc", args: ["/input.docx", "-t", "markdown", "--fail-if-warnings"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  expect(status.exitCode).toBe(0);
  expect(stderr).toBe("");
  expect(stdout).toBe(`$\\sqrt{${extendedMath[2][1]}}$\n`);
  expect(await readFuseFile(fs, "/input.docx")).toEqual(bytes);
});

it.each([
  `<m:rad><m:deg>${run("3")}</m:deg></m:rad>`,
  `<m:sSup><m:e>${run("x")}</m:e></m:sSup>`,
  `<m:rad><m:radPr><m:degHide m:val="invalid"/></m:radPr><m:deg/><m:e>${run("x")}</m:e></m:rad>`,
  `<m:m><m:mr><m:e>${run("x")}</m:e></m:mr><m:mr><m:e>${run("y")}</m:e><m:e>${run("z")}</m:e></m:mr></m:m>`,
  `<m:acc><m:accPr><m:chr m:val="unknown"/></m:accPr><m:e>${run("x")}</m:e></m:acc>`,
  `<m:d><m:dPr><m:begChr m:val="&#92;input{file}"/></m:dPr><m:e>${run("x")}</m:e></m:d>`,
  `<m:nary><m:naryPr><m:chr m:val="unknown"/></m:naryPr><m:sub/><m:sup/><m:e>${run("x")}</m:e></m:nary>`,
  ...['<m:limLoc m:val="invalid"/>', '<m:limLoc m:val=""/>', '<m:limLoc><m:r/></m:limLoc>'].map(property =>
    `<m:nary><m:naryPr>${property}</m:naryPr><m:sub/><m:sup/><m:e>${run("x")}</m:e></m:nary>`),
  `<m:sSup><m:e>${run("x")}</m:e><m:sup>${run("2")}</m:sup><m:sup>${run("3")}</m:sup></m:sSup>`
])("diagnoses unsupported or malformed OMML and honors fail-if-warnings: %s", async source => {
  const bytes = await archive(`<w:p><w:r><w:t>Before</w:t></w:r>${equation(source)}<w:r><w:t>after</w:t></w:r></w:p>`);
  const result = await convert([{bytes}], {from: "docx", to: "json"}, {});
  expect(result.diagnostics).toContainEqual(expect.objectContaining({code: "W_PRESENTATION_LOSS", format: "docx", message: expect.stringContaining("OMML")}));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  await writeFuseFile(fs, "/output.json", encode("KEEP"));
  let stderr = "";
  const status = await createPandocCommand().execute({command: "pandoc", args: ["/input.docx", "-o", "/output.json", "--fail-if-warnings"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  expect(status.exitCode).not.toBe(0);
  expect(stderr).toContain("OMML");
  expect(await readFuseFile(fs, "/input.docx")).toEqual(bytes);
  expect(await readFuseFile(fs, "/output.json")).toEqual(encode("KEEP"));
});

it.each(["depth", "text", "nodes", "work", "xmlDepth", "retainedBytes"] as const)("bounds DOCX math with the %s limit", async limit => {
  await expect(readDocument({bytes: input}, {from: "docx"}, {limits: {[limit]: 1}})).rejects.toMatchObject({code: "E_LIMIT"});
});

it("cancels DOCX math reading at a cooperative checkpoint", async () => {
  const controller = new AbortController();
  await expect(readDocument({bytes: input}, {from: "docx"}, {signal: controller.signal, async yield() {controller.abort();}}))
    .rejects.toMatchObject({code: "E_CANCELLED"});
});

it("bounds and cancels projection itself after XML parsing", async () => {
  const root = parseDocumentXml(encode(`<m:oMath xmlns:m="${mathNamespace}">${run("x".repeat(10000))}</m:oMath>`)).root;
  const children = (node: typeof root) => node.children;
  for (const limits of [{text: 4}, {retainedBytes: 100}, {work: 8}, {depth: 2}]) {
    await expect(readDocxMath(root, new ExecutionContext("read", {limits}), children)).rejects.toMatchObject({code: "E_LIMIT"});
  }
  const controller = new AbortController();
  let yields = 0;
  const ctx = new ExecutionContext("read", {signal: controller.signal, async yield() {yields++; controller.abort();}});
  await expect(readDocxMath(root, ctx, children)).rejects.toMatchObject({code: "E_CANCELLED"});
  expect(yields).toBe(1);
});

it("bounds nested radicals and matrix projection after XML parsing", async () => {
  let source: string = extendedMath[2][0];
  for (let i = 0; i < 8; i++) source = `<m:rad><m:deg/><m:e>${source}</m:e></m:rad>`;
  const root = parseDocumentXml(encode(`<m:oMath xmlns:m="${mathNamespace}">${source}</m:oMath>`)).root;
  for (const limits of [{text: 4}, {retainedBytes: 100}, {work: 8}, {depth: 8}]) {
    await expect(readDocxMath(root, new ExecutionContext("read", {limits}), node => node.children)).rejects.toMatchObject({code: "E_LIMIT"});
  }
});
