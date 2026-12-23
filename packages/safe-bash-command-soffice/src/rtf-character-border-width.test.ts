import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-character-border-width-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const routes = ["sync", "async", "command", "file"] as const;
async function convert(source: string, format: string, route: typeof routes[number]) {
  const input = encode(source), original = input.slice(), args = ["--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  return node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
}
function inspect(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  return nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(p => {
    function characters(node: XmlElement, inherited?: number): {char: string; width: number | undefined}[] {
      const props = format === "docx" ? node.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:bdr") : styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:text-properties");
      const border = props && attr(props, format === "docx" ? "w:val" : "loext:border");
      const width = !border ? inherited : border === "none" || border === "nil" ? undefined : format === "docx" ? Number(attr(props!, "w:sz")) / 8 : Number.parseFloat(border);
      if (node.name === "w:t" || node.name === "text:s") return [...text(node)].map(char => ({char, width}));
      return node.content.flatMap(c => c.kind === "element" ? characters(c, width) : c.kind === "text" && format === "odt" ? [...c.text].map(char => ({char, width})) : []);
    }
    return characters(p);
  });
}
for (const sample of cases) it(`retains recorded character-border thickness: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const actual = inspect(await convert(sample.rtf, sample.format, sample.format === "docx" ? "sync" : "async"), sample.format);
  const expected = sample.paragraphs.map(p => p.segments.flatMap(segment => {
    const properties = segment.properties as {sz?: string; border?: string};
    const width = properties.sz ? Number(properties.sz) / 8 : properties.border && properties.border !== "none" ? Number.parseFloat(properties.border) : undefined;
    return [...segment.text].map(char => ({char, width}));
  }));
  assert.deepEqual(actual.map(p => p.map(c => c.char)), expected.map(p => p.map(c => c.char)));
  actual.forEach((p, pi) => p.forEach((char, ci) => {
    const width = expected[pi]![ci]!.width;
    if (width === undefined) assert.equal(char.width, undefined);
    else assert.ok(Math.abs(char.width! - width) <= 0.011, `${sample.name}: ${char.char} width ${char.width}, expected ${width}`);
  }));
});
for (const [format, route] of [["docx", "command"], ["odt", "file"]] as const) it(`keeps three-point character borders through ${route}`, async () => {
  const sample = cases.find(c => c.name === `${format}-thick`)!;
  const paragraphs = inspect(await convert(sample.rtf, format, route), format);
  assert.deepEqual(paragraphs.map(p => p.map(c => c.char).join("")), ["Before boxed after.", "Second visible."]);
  assert.deepEqual(paragraphs[0]!.filter(c => c.width !== undefined), [..."boxed"].map(char => ({char, width: 3})));
});
const document = (body: string) => String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\f0\fs22 ${body}}`;
it("keeps widths on the selected character border and restores fresh groups", async () => {
  const source = document(String.raw`\brdrw60 U{\chbrdr\brdrs\brdrw20 A{\chbrdr\brdrs\brdrw60 B}C\pard D\plain E}F`);
  assert.deepEqual(inspect(await convert(source, "docx", "sync"), "docx"), [[
    {char: "U", width: undefined}, {char: "A", width: 1}, {char: "B", width: 3}, {char: "C", width: 1}, {char: "D", width: 1}, {char: "E", width: undefined}, {char: "F", width: undefined}
  ]]);
});
for (const route of routes) it(`reserves the additional character-border width in PDF (${route})`, async () => {
  const sample = cases.find(c => c.name === "docx-thick")!;
  const thick = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  const thin = PdfDocument.load(await convert(sample.rtf.replace(String.raw`\brdrw60`, String.raw`\brdrw20`), "pdf", route)).getPage(0).evaluateDisplayList();
  assert.equal(thick.glyphs.map(g => g.unicode).join(""), "Before boxed after.Second visible.");
  assert.deepEqual(thick.paths.map(p => p.strokeWidth), [3, 3, 3, 3]);
  assert.deepEqual(thin.paths.map(p => p.strokeWidth), [1, 1, 1, 1]);
  // Recorded WASM: boxed x 105.05 -> 107.05; first baseline 83.7 -> 85.7;
  // following baseline 98.15 -> 102.15 (PDF coordinates are measured from the bottom).
  assert.ok(Math.abs(thick.glyphs[7]!.matrix[4] - thin.glyphs[7]!.matrix[4] - 2) < 0.01);
  assert.ok(Math.abs(thin.glyphs[0]!.baselineY - thick.glyphs[0]!.baselineY - 2) < 0.01);
  assert.ok(Math.abs(thin.glyphs.at(-1)!.baselineY - thick.glyphs.at(-1)!.baselineY - 4) < 0.01);
});
for (const format of ["docx", "odt"]) it(`changes only character-border thickness in ${format}`, async () => {
  const sample = cases.find(c => c.name === `${format}-thick`)!;
  const thick = readZipArchiveEntries(await convert(sample.rtf, format, format === "odt" ? "async" : "sync"));
  const thin = readZipArchiveEntries(await convert(sample.rtf.replace(String.raw`\brdrw60`, String.raw`\brdrw20`), format, format === "odt" ? "async" : "sync"));
  const part = format === "docx" ? "word/document.xml" : "content.xml";
  assert.deepEqual([...thick.keys()].sort(), [...thin.keys()].sort());
  for (const [name, bytes] of thick) if (name !== part) assert.deepEqual(bytes, thin.get(name), name);
  function canonical(node: XmlElement): unknown {
    return {name: node.name, attributes: node.attributes.map(a => ({name: a.name, value: node.name === "w:bdr" && a.name === "w:sz" ? "width" : a.name === "loext:border" && a.value.includes(" ") ? a.value.slice(a.value.indexOf(" ")) : a.value})),
      content: node.content.map(c => c.kind === "element" ? canonical(c) : c)};
  }
  assert.deepEqual(canonical(parseXml(decode(thick.get(part)), {retainContent: true})), canonical(parseXml(decode(thin.get(part)), {retainContent: true})));
});
it("quantizes widths without changing inherited border ownership", async () => {
  const source = document(String.raw`{\chbrdr\brdrs\brdrw20 A{\brdrw60 B}C\brdrw7 D\brdrw1 E\brdrw2 F}G`);
  assert.deepEqual(inspect(await convert(source, "docx", "sync"), "docx")[0], [
    {char: "A", width: 1}, {char: "B", width: 3}, {char: "C", width: 3}, {char: "D", width: 0.25}, {char: "E", width: 0.125}, {char: "F", width: 0.125}, {char: "G", width: undefined}
  ]);
});
it("retains width through spilled group state and leaves later conversions clean", async () => {
  const source = document(String.raw`{\chbrdr\brdrs\brdrw20 A${"{".repeat(260)}\chbrdr\brdrs\brdrw60 B${"}".repeat(260)}C}D`);
  assert.deepEqual(inspect(await convert(source, "docx", "file"), "docx")[0], [
    {char: "A", width: 1}, {char: "B", width: 3}, {char: "C", width: 1}, {char: "D", width: undefined}
  ]);
  assert.deepEqual(inspect(await convert(document("Clean"), "docx", "file"), "docx")[0], [..."Clean"].map(char => ({char, width: undefined})));
});
for (const failure of ["input", "output", "cancel", "invalid-width"] as const) it(`keeps source and output intact on character-border ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const sample = cases.find(c => c.name === "docx-thick")!;
  const input = encode(failure === "invalid-width" ? sample.rtf.replace(String.raw`\brdrw60`, String.raw`\brdrw640`) : sample.rtf), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    let diagnostic = "";
    const execute = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort();}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (failure === "invalid-width") {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes("Invalid RTF character border width"), diagnostic);
    } else await assert.rejects(execute);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await backing.destroy();}
});
