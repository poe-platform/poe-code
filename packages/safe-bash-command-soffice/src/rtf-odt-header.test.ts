import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import recorded from "./rtf-odt-header-cases.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.name === "text:tab" ? "\t" : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), content = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const master = styles.find(n => n.name === "style:master-page"), layout = styles.find(n => n.name === "style:page-layout" && attr(n, "style:name") === (master && attr(master, "style:page-layout-name")));
  const header = master?.children.find(n => n.name === "style:header");
  const properties = layout?.children.find(n => n.name === "style:page-layout-properties");
  const headerProperties = layout?.children.find(n => n.name === "style:header-style")?.children.find(n => n.name === "style:header-footer-properties");
  return {parts, styles, headerProperties, properties, header: header ? [...elements(header)].filter(n => n.name === "text:p").map(text) : [],
    body: [...elements(content)].filter(n => n.name === "text:p").map(text),
    headerSpans: header ? [...elements(header)].filter(n => n.name === "text:span") : []};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

// Compact source and structure observations from recorded LibreOffice WASM exports.
// Story placement and page geometry are separate from unchanged body package bytes.
for (const sample of recorded.cases) it(`preserves the recorded editable ODT default header: ${sample.name}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.header, sample.header);
  assert.deepEqual(actual.body, sample.body);
  assert.deepEqual(files.get("/input.rtf"), original);
  if (sample.headerProperties) {
    assert.ok(actual.properties); assert.ok(actual.headerProperties);
    for (const [name, expected] of Object.entries(sample.page)) if (name !== "margin-gutter") {
      assert.ok(Math.abs(odtLength(attr(actual.properties, `fo:${name}`)) - odtLength(expected)) < 0.05, name);
    }
    for (const name of ["min-height", "margin-bottom"] as const)
      assert.ok(Math.abs(odtLength(attr(actual.headerProperties, `fo:${name}`)) - odtLength(sample.headerProperties[name])) < 0.05, name);
    assert.equal(attr(actual.headerProperties, "style:dynamic-spacing"), sample.headerProperties["dynamic-spacing"]);
    const span = actual.headerSpans.find(n => text(n) === "HEADER.")!;
    const style = actual.styles.find(n => n.name === "style:style" && attr(n, "style:name") === attr(span, "text:style-name"))!;
    const font = style.children.find(n => n.name === "style:text-properties")!;
    assert.equal(attr(font, "fo:font-family"), "Times New Roman");
    assert.equal(attr(font, "fo:font-size"), "12pt");
    assert.equal(attr(font, "style:letter-kerning"), "false");
  } else assert.equal(actual.headerProperties, undefined);
  const control = new Map([["/input.rtf", encode(recorded.cases[0]!.rtf)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], control)).exitCode, 0);
  const baseline = inspect(control.get("/input.odt")!);
  assert.deepEqual([...actual.parts.keys()], [...baseline.parts.keys()]);
  for (const [name, bytes] of actual.parts) if (name !== "styles.xml") assert.deepEqual(bytes, baseline.parts.get(name), name);
});

for (const route of ["command", "file"] as const) it(`preserves ODT header ownership through ${route}`, async () => {
  const sample = recorded.cases[1]!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(await readFuseFile(fs, "/output/input.odt"));
    assert.deepEqual(actual.header, sample.header); assert.deepEqual(actual.body, sample.body);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.rtf", "output"]);
  } finally {await fs.destroy();}
});

it("keeps synchronous ODT header rejection atomic", () => {
  const input = encode(recorded.cases[1]!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("asynchronous runSofficeCli API"));
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});

it("keeps escaped header text separate from the body and later documents", async () => {
  const sample = recorded.cases[1]!, files = new Map([["/input.rtf", encode(sample.rtf.replace("HEADER.", "A <& B"))]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.header, ["A <& B"]); assert.deepEqual(actual.body, sample.body);
  files.set("/input.rtf", encode(recorded.cases[0]!.rtf));
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!).header, []);
});

for (const mode of ["input limit", "output limit", "cancellation", "output open"] as const) it(`keeps ODT header conversion bounded and atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(recorded.cases[1]!.rtf), saved = encode("previous ODT"), handles = new Set<unknown>();
  const tracked = {...fs,
    async open(...args: Parameters<typeof fs.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancellation") controller.abort(failure);
      }
      const handle = await fs.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 65536); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.odt", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks}), error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input); assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});
