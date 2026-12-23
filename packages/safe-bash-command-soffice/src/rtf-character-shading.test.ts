import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-character-shading.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
async function convert(source: string, format: string, route: Route) {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
function runs(bytes: Uint8Array, format: string) {
  const zip = readZipArchiveEntries(bytes), root = parseXml(decode(zip.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  if (format === "docx") return [...elements(root)].filter(n => n.name === "w:r").map(run => {
    const props = run.children.find(n => n.name === "w:rPr");
    const shd = props?.children.find(n => n.name === "w:shd");
    if (shd) assert.equal(attr(shd, "w:val"), "clear");
    return {text: [...elements(run)].filter(n => n.name === "w:t").map(n => n.text).join(""), fill: attr(shd, "w:fill")?.toLowerCase() ?? null};
  }).filter(run => run.text);
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const result: {text: string; fill: string | null}[] = [];
  function walk(node: XmlElement, fill: string | null = null) {
    // Character backgrounds are independent of paragraph backgrounds.
    if (node.name === "text:span") fill = attr(styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:text-properties"), "fo:background-color")?.toLowerCase() ?? fill;
    if (node.name === "text:s") {result.push({text: " ".repeat(Number(attr(node, "text:c") ?? 1)), fill}); return;}
    for (const part of node.content) {
      if (part.kind === "element") walk(part, fill);
      else if (part.kind === "text") result.push({text: part.text, fill});
    }
  }
  for (const p of [...elements(root)].filter(n => n.name === "text:p")) walk(p);
  return result;
}
for (const fixture of recorded.cases) {
  // The retained and buffered DOCX writers are distinct. ODT has one writer.
  for (const route of fixture.cohort === "docx" ? ["command", "sync"] as const : ["async"] as const)
  it(`retains recorded ${fixture.cohort} character shading ${fixture.variant} (${route})`, async () => {
    const actual = runs(await convert(fixture.source, fixture.cohort, route), fixture.cohort);
    assert.deepEqual(actual.flatMap(run => Array.from(run.text, c => [c, run.fill])), fixture.runs.flatMap(run => Array.from(run.text, c => [c, run.fill])));
    if (fixture.variant === "run-zero" && fixture.cohort === "docx") assert.deepEqual(actual.filter(run => run.text.includes("clear")), [{text: "clear", fill: "auto"}]);
  });
  if (fixture.variant !== "highlight-control") for (const route of ["command", "sync"] as const)
  it(`paints only the scoped character fill for ${fixture.cohort} ${fixture.variant} (${route})`, async () => {
    const page = PdfDocument.load(await convert(fixture.source, "pdf", route)).getPage(0).evaluateDisplayList();
    const expected = fixture.runs.flatMap(run => Array.from(run.text, c => [c, run.fill?.startsWith("#") ? run.fill.slice(1) : run.fill === "auto" || run.fill === "transparent" ? null : run.fill] as const));
    assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(([c]) => c).join(""));
    for (const [index, glyph] of page.glyphs.entries()) {
      const fill = expected[index]![1], x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY + glyph.fontSize / 3;
      const behind = page.paths.filter(path => path.fillColor && path.segments.some(s => s.kind === "rect" && x > s.x && x < s.x + s.width && y > s.y && y < s.y + s.height));
      assert.equal(behind.length, fill ? 1 : 0, `background behind ${glyph.unicode} at ${index}`);
      if (fill) {
        const color = behind[0]!.fillColor!;
        assert.deepEqual([color.r, color.g, color.b].map(value => Math.round(value * 255)), [0, 2, 4].map(offset => parseInt(fill.slice(offset, offset + 2), 16)));
      }
    }
  });
}
for (const [route, format] of [["file", "docx"], ["async", "docx"], ["command", "odt"]] as const)
it(`retains explicit shading reset via ${route} ${format}`, async () => {
  const fixture = recorded.cases.find(c => c.cohort === format && c.variant === "run-zero")!;
  assert.ok(runs(await convert(fixture.source, format, route), format).some(run => run.fill === (format === "docx" ? "auto" : "transparent")));
});

for (const mode of ["input limit", "output limit", "cancel", "invalid color"] as const)
it(`keeps shaded input and prior output intact on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const fixture = recorded.cases.find(c => c.cohort === "docx" && c.variant === "run-zero")!;
  const input = encode(mode === "invalid color" ? fixture.source.replace("\\chcbpat1", "\\chcbpat999") : fixture.source);
  const previous = encode("previous document"), reason = new Error("cancel shaded document");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(reason); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", previous);
    let diagnostic = "";
    const command = createSofficeCommand({limits: mode === "input limit" ? {maxInputBytes: 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    const pending = command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "invalid color") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("Invalid RTF color reference"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "cancel" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});

for (const route of ["command", "sync"] as const)
it(`keeps black shading, nested formatting, and resets across chunks (${route})`, async () => {
  const text = "scoped".repeat(1000);
  const source = String.raw`{\rtf1\ansi{\colortbl;\red0\green0\blue0;}\pard Before {\chcbpat1\b ${text}{\chcbpat0\i clear}black} after.\par}`;
  const output = await convert(source, "docx", route), actual = runs(output, "docx");
  assert.deepEqual(actual.flatMap(run => Array.from(run.text, c => [c, run.fill])), [
    ...Array.from("Before ", c => [c, null]), ...Array.from(text, c => [c, "000000"]),
    ...Array.from("clear", c => [c, "auto"]), ...Array.from("black", c => [c, "000000"]), ...Array.from(" after.", c => [c, null])
  ]);
  const root = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")));
  const clear = [...elements(root)].find(n => n.name === "w:r" && n.children.some(c => c.name === "w:t" && c.text === "clear"));
  const properties = clear?.children.find(n => n.name === "w:rPr");
  assert.ok(properties?.children.some(n => n.name === "w:b"));
  assert.ok(properties?.children.some(n => n.name === "w:i"));
});
