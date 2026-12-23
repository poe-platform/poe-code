import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-odt-line-cases.json" with {type: "json"};
import families from "./rtf-odt-family-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspectXml(xml: string) {
  const root = parseXml(xml, {retainContent: true}), nodes = [...elements(root)];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const read = (node: XmlElement, inherited: Record<string, string> = {}): {text: string; properties: Record<string, string>}[] => {
    const properties = {...inherited}, style = styles.get(attr(node, "text:style-name"));
    for (const a of style?.children.find(n => n.name === "style:text-properties")?.attributes ?? []) properties[a.name] = a.value;
    if (node.name === "draw:frame") return [];
    const token = (text: string) => ({text, properties});
    if (node.name === "text:line-break") return [token("\n")];
    if (node.name === "text:tab") return [token("\t")];
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => token(" "));
    return node.content.flatMap(c => c.kind === "element" ? read(c, properties) : c.kind === "text" ? [...c.text].map(token) : []);
  };
  const characters = nodes.filter(n => n.name === "text:p").flatMap(n => read(n));
  const text = (node: XmlElement): string => node.name === "text:line-break" ? "\n" : node.name === "text:tab" ? "\t" : node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" ? child.text : "").join("");
  return {root, characters, breakStyles: characters.filter(c => c.text === "\n").map(c => c.properties), paragraphs: nodes.filter(n => n.name === "text:p").map(text), breaks: nodes.filter(n => n.name === "text:line-break").length, tabs: nodes.filter(n => n.name === "text:tab").length};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["async", "file"] as const) for (const sample of cases)
it(`preserves recorded ODT manual-line scope: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), path = "/" + sample.filename, output = path.slice(0, -4) + ".odt", files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, path, input);
    const args = ["--convert-to", "odt", path];
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "async" ? files.get(output)! : await readFuseFile(fs, output), parts = readZipArchiveEntries(bytes), actual = inspectXml(new TextDecoder().decode(parts.get("content.xml"))), before = inspectXml(sample.baselineXml);
    if (["table-line-exclusion", "story-line-exclusion", "empty-real-paragraph-control"].includes(sample.name)) assert.equal(hash(bytes), (sample.name === "empty-real-paragraph-control" ? "4f16409b15419314bdea6ef4d7dde5851ef6aeeb2f969b34e5700abf7e28a7ac" : sample.baselineSHA256), "tables, stories and empty real paragraphs retain exact baseline bytes");
    else {
      if (sample.name === "whitespace-line-component") {
        assert.deepEqual(sample.paragraphs, ["BEFORE\u2006 \u2006 \n SAMPLE\n", "SECOND."]);
        assert.deepEqual(actual.paragraphs, ["BEFORE  \n SAMPLE\n", "SECOND."], "ordinary spaces survive; legacy U+2006 substitution remains separate");
      } else assert.deepEqual(actual.paragraphs, sample.paragraphs);
      assert.equal(actual.breaks, sample.breakElements);
      const style = (p: Record<string, string>) => [p["fo:font-family"], p["fo:font-size"], p["fo:color"] ?? "auto", p["style:letter-kerning"], p["fo:font-weight"] ?? "normal", p["fo:font-style"] ?? "normal", p["style:text-underline-style"] ?? "none", p["style:text-line-through-style"] ?? "none"];
      const reference = sample.referenceTokens.flat().filter(t => t.kind === "line-break").map(t => {
        const p = sample.referenceStyles[t.style]! as Record<string, string>, fo = "{urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0}", st = "{urn:oasis:names:tc:opendocument:xmlns:style:1.0}";
        return [p[st + "font-name"], p[fo + "font-size"], p[fo + "color"] ?? "auto", p[st + "letter-kerning"], p[fo + "font-weight"] ?? "normal", p[fo + "font-style"] ?? "normal", p[st + "text-underline-style"] ?? "none", p[st + "text-line-through-style"] ?? "none"];
      });
      assert.deepEqual(actual.breakStyles.map(style), reference);
      const referenceTabs = sample.referenceTokens.flat().filter(t => t.kind === "tab").map(t => {
        const p = sample.referenceStyles[t.style]! as Record<string, string>, fo = "{urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0}", st = "{urn:oasis:names:tc:opendocument:xmlns:style:1.0}";
        return [p[st + "font-name"], p[fo + "font-size"], p[fo + "color"] ?? "auto", p[st + "letter-kerning"], p[fo + "font-weight"] ?? "normal", p[fo + "font-style"] ?? "normal", p[st + "text-underline-style"] ?? "none", p[st + "text-line-through-style"] ?? "none"];
      });
      assert.deepEqual(actual.characters.filter(c => c.text === "\t").map(c => style(c.properties)), referenceTabs);
    }
    if (sample.name === "empty-real-paragraph-control") assert.deepEqual(actual.paragraphs, sample.paragraphs);
    assert.equal(actual.tabs, sample.tabElements);
    assert.deepEqual(actual.characters.filter(c => c.text.trim()), before.characters.filter(c => c.text.trim()), "non-whitespace text retains every existing character property");
    if (!sample.breakElements && !sample.tabElements) assert.equal(hash(bytes), (sample.name === "empty-real-paragraph-control" ? "4f16409b15419314bdea6ef4d7dde5851ef6aeeb2f969b34e5700abf7e28a7ac" : sample.baselineSHA256));
    assert.deepEqual([...parts.keys()].sort(), ["content.xml", ...Object.keys(sample.baselineParts)].sort());
    for (const [name, digest] of Object.entries(sample.baselineParts)) assert.equal(hash(parts.get(name)!), digest, name);
    assert.deepEqual(route === "async" ? files.get(path) : await readFuseFile(fs, path), input);
  } finally {await fs.destroy();}
});

for (const sample of cases) it(`keeps sync ODT rejection atomic: ${sample.name}`, () => {
  const input = encode(sample.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(files.get("/input.odt"), saved);
});

for (const name of ["plain", "line-leading", "line-repeat"]) it(`exposes ODT manual lines through the command: ${name}`, async () => {
  const sample = cases.find(c => c.name === name)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--convert-to", "odt", "/input.rtf"]), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.odt"));
    assert.deepEqual(inspectXml(new TextDecoder().decode(parts.get("content.xml"))).paragraphs, sample.paragraphs);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds manual-line ODT I/O and preserves destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(c => c.name === "line-repeat")!, input = encode(sample.rtf), saved = encode("previous ODT"), handles = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancel") controller.abort(failure);
      }
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      const parts = readZipArchiveEntries(await readFuseFile(backing, "/input.odt"));
      assert.deepEqual(inspectXml(new TextDecoder().decode(parts.get("content.xml"))).paragraphs, sample.paragraphs);
    } else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("preserves repeated ODT manual lines around UTF-8 boundaries without creating paragraphs", async () => {
  const prefix = "A".repeat(4095), input = encode("{\\rtf1\\ansi\\uc1 " + prefix + "\\u233?\\line\\line " + "\\u30028?\\line ".repeat(256) + "}"), files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0);
  const parts = readZipArchiveEntries(files.get("/input.odt")!), actual = inspectXml(new TextDecoder().decode(parts.get("content.xml")));
  assert.deepEqual(actual.paragraphs, [prefix + "é\n\n" + "界\n".repeat(256)]);
  assert.equal(actual.breaks, 258);
  assert.deepEqual(files.get("/input.rtf"), input);
});

// These existing font/paragraph controls previously counted an inline LF as
// another paragraph. Keep the same fonts, alignment and indents around the LF.
for (const [name, controls, left, first, right, alignment] of [
  ["family", "", 0, 0, 0, "left"],
  ["alignment", "\\qc", 0, 0, 0, "center"],
  ["left", "\\li720\\qc", 36, 0, 0, "center"],
  ["first", "\\li720\\fi360\\qc", 36, 18, 0, "center"],
  ["right", "\\li720\\fi360\\ri720\\qc", 36, 18, 36, "center"],
  ["kerning", "\\li720\\fi360\\ri540\\qc", 36, 18, 27, "center"]
] as const) it(`keeps legacy ${name} control properties across the same inline ODT break`, async () => {
  const rtf = families.controls.find(c => c.name === "tabs-lines")!.rtf.replace("\\rtf1", "\\rtf1" + controls), input = encode(rtf), files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const parts = readZipArchiveEntries(files.get("/input.odt")!), actual = inspectXml(new TextDecoder().decode(parts.get("content.xml")));
  assert.deepEqual(actual.paragraphs, ["A\tB\nC", "D"]); assert.equal(actual.breaks, 1); assert.equal(actual.tabs, 1);
  assert.deepEqual(actual.characters.map(c => [c.text, c.properties["fo:font-family"]]), [..."A\tB\n"].map(c => [c, "Arial"]).concat([["C", "Courier New"], ["D", "Calibri"]]));
  const nodes = [...elements(actual.root)], styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  for (const p of nodes.filter(n => n.name === "text:p")) {
    const properties = styles.get(attr(p, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties");
    const value = (key: string) => properties?.attributes.find(a => a.name === key)?.value;
    assert.deepEqual([Number((value("fo:margin-left") ?? "0pt").slice(0, -2)), Number((value("fo:text-indent") ?? "0pt").slice(0, -2)), Number((value("fo:margin-right") ?? "0pt").slice(0, -2)), value("fo:text-align") ?? "left"], [left, first, right, alignment]);
  }
});
