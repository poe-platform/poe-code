import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-odt-proportional-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)], styles = new Map(nodes.filter(n => n.name === "style:style" && attr(n, "style:family") === "paragraph").map(n => [attr(n, "style:name"), n]));
  const properties = (node: XmlElement) => styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties");
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.name === "text:tab" ? "\t" : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  const paragraphs = nodes.filter(n => n.name === "text:p");
  // Resolve paragraph styles so the comparison ignores only exact line height and
  // their generated names, retaining all other formatting and document content.
  const canonical = (node: XmlElement): unknown => {
    if (node.name === "style:style" && styles.has(attr(node, "style:name"))) return undefined;
    const style = properties(node);
    const attributes = node.attributes.filter(a => !style || a.name !== "text:style-name").map(a => [a.name, a.value]);
    attributes.push(...(style?.attributes ?? []).filter(a => a.name !== "fo:line-height").map(a => [a.name, a.value]));
    return [node.name, attributes.sort(), node.content.flatMap(c => {
      if (c.kind !== "element") return c.kind === "text" ? [c.text] : [];
      const child = canonical(c); return child === undefined ? [] : [child];
    }), style?.children.map(canonical) ?? []];
  };
  return {parts, canonical: canonical(root), paragraphs: paragraphs.map(text), lineProperties: paragraphs.map(p => properties(p) && attr(properties(p)!, "fo:line-height"))};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const sample of recorded.cases.filter(c => c.name.startsWith("exact") || c.name === "plain")) it(`preserves recorded ODT exact spacing and reset: ${sample.name}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.paragraphs, sample.paragraphs);
  assert.deepEqual(actual.lineProperties, sample.name.startsWith("exact") ? sample.lineProperties.map(p => "line-height" in p && p["line-height"] !== undefined ? Math.round(Number.parseFloat(p["line-height"]) * 72 * 20) / 20 + "pt" : undefined) : [undefined, undefined]);
  const control = new Map([["/input.rtf", encode(recorded.cases[0]!.rtf)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], control)).exitCode, 0);
  const baseline = inspect(control.get("/input.odt")!);
  assert.deepEqual(actual.canonical, baseline.canonical, "only exact line height changes");
  assert.deepEqual([...actual.parts.keys()], [...baseline.parts.keys()]);
  for (const [name, bytes] of actual.parts) if (name !== "content.xml") assert.deepEqual(bytes, baseline.parts.get(name), name);
  assert.deepEqual(files.get("/input.rtf"), original);
});

it("keeps the minimum-12 control distinct from exact line height", async () => {
  const input = encode(recorded.cases.find(c => c.name === "minimum-12")!.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!).lineProperties, [undefined, undefined]);
});

for (const route of ["command", "file"] as const) it(`preserves ODT exact spacing through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "exact-24")!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(await readFuseFile(fs, "/input.odt"));
    assert.deepEqual(actual.lineProperties, ["24pt", undefined]);
    assert.deepEqual(actual.paragraphs, sample.paragraphs);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("preserves exact groups, character resets, zero and paragraph resets", async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\fs24\sl-240\slmult0 A\plain B\par{\sl-480 C\par}D\par\sl0 E\par\sl-360\slmult1 F\par\pard LAST.}`);
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.paragraphs, ["AB", "C", "D", "E", "F", "LAST."]);
  assert.deepEqual(actual.lineProperties, ["12pt", "24pt", "12pt", undefined, "150%", undefined]);
});

it("combines exact spacing with existing paragraph properties", async () => {
  const rtf = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\fs24\sb240\sa480\qc\li360\fi180\ri540\tqr\tx1440\sl-480\slmult0 A\tab B\par\pard C\par}`;
  const files = new Map([["/input.rtf", encode(rtf)]]), control = new Map([["/input.rtf", encode(rtf.replace("\\sl-480\\slmult0", ""))]]);
  for (const input of [files, control]) assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], input)).exitCode, 0);
  const actual = inspect(files.get("/input.odt")!), baseline = inspect(control.get("/input.odt")!);
  assert.deepEqual(actual.lineProperties, ["24pt", undefined]);
  assert.deepEqual(actual.canonical, baseline.canonical, "preserve alignment, indents, paragraph spacing, tabs and fonts");
});

for (const mode of ["input limit", "output limit", "cancel", "output open"] as const)
it(`keeps exact ODT output atomic and releases handles on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const input = encode(recorded.cases.find(c => c.name === "exact-24")!.rtf), saved = encode("previous ODT");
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
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks}),
    error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("keeps synchronous ODT rejection atomic with exact spacing", () => {
  const input = encode(recorded.cases.find(c => c.name === "exact-24")!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.equal(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files).exitCode, 1);
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});
