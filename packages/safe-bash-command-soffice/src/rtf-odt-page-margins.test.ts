import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import cases from "./rtf-odt-page-margins-cases.json" with {type: "json"};
import normalized from "./rtf-odt-family-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), styles = parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true});
  const all = [...elements(styles)], layouts = all.filter(n => n.name === "style:page-layout"), masters = all.filter(n => n.name === "style:master-page");
  assert.ok(layouts.length <= 1);
  assert.equal(masters.length, layouts.length);
  if (layouts.length) {
    assert.deepEqual(styles.children.map(n => n.name), ["office:styles", "office:automatic-styles", "office:master-styles"]);
    assert.deepEqual(layouts[0]!.attributes.map(a => a.name), ["style:name"]);
    assert.deepEqual(masters[0]!.attributes.map(a => a.name).sort(), ["style:name", "style:page-layout-name"]);
    assert.equal(attr(masters[0]!, "style:page-layout-name"), attr(layouts[0]!, "style:name"));
    assert.deepEqual(masters[0]!.children, []);
    assert.deepEqual(layouts[0]!.children.map(n => n.name), ["style:page-layout-properties"]);
  }
  const properties = layouts[0]?.children[0];
  if (properties) assert.deepEqual(properties.attributes.map(a => a.name).sort(),
    attr(properties, "fo:margin") ? ["fo:margin", "fo:page-height", "fo:page-width"] :
      ["fo:margin-bottom", "fo:margin-left", "fo:margin-right", "fo:margin-top", "fo:page-height", "fo:page-width"]);
  const width = properties ? Math.round(odtLength(attr(properties, "fo:page-width")) * 2540 / 72) : 21590;
  const height = properties ? Math.round(odtLength(attr(properties, "fo:page-height")) * 2540 / 72) : 27940;
  const margins = Object.fromEntries(["left", "right", "top", "bottom"].map(side => [side,
    properties ? Math.round(odtLength(attr(properties, "fo:margin-" + side) ?? attr(properties, "fo:margin")) * 2540 / 72) : 2000]));
  const escape = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const canonical = (node: XmlElement): string => {
    if (width === 21590 && height === 27940 && (node.name === "office:automatic-styles" || node.name === "office:master-styles")) return "";
    const attributes = node.attributes.filter(a => node.name !== "style:page-layout-properties" ||
      !["fo:margin", "fo:margin-left", "fo:margin-right", "fo:margin-top", "fo:margin-bottom"].includes(a.name));
    return `<${node.name}${attributes.map(a => ` ${a.name}="${escape(a.value)}"`).sort().join("")}>${node.content.map(c => c.kind === "element" ? canonical(c) : c.kind === "text" ? escape(c.text) : "").join("")}</${node.name}>`;
  };
  return {width, height, margins, styles: hash(canonical(styles)),
    parts: Object.fromEntries([...parts].filter(([name]) => name !== "styles.xml").map(([name, bytes]) => [name, hash(bytes)]))};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["async", "file"] as const) for (const sample of cases)
it(`preserves recorded RTF ODT page margins: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"), actual = inspect(bytes);
    assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
    assert.deepEqual(actual.margins, sample.margins);
    assert.equal(actual.styles, sample.baselineStylesSHA256);
    assert.deepEqual(actual.parts, sample.baselineParts, "preserve content.xml fonts, paragraphs, normalized markup and every other ZIP entry");
    if (Object.values(sample.margins).every(value => value === 2000)) assert.equal(hash(bytes), sample.baselineSHA256, "explicit 2cm margins retain their original bytes and dimension metadata");
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const name of ["left", "right-tight"])
it(`exposes RTF ODT page margins through the command: ${name}`, async () => {
  const sample = cases.find(c => c.name === name)!, fs = createMemoryFuseFileSystem(), input = encode(sample.rtf);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--convert-to", "odt", "/input.rtf"]), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(await readFuseFile(fs, "/input.odt"));
    assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
    assert.deepEqual(actual.margins, sample.margins);
    assert.equal(actual.styles, sample.baselineStylesSHA256);
    assert.deepEqual(actual.parts, sample.baselineParts);
  } finally {await fs.destroy();}
});

for (const sample of normalized.controls)
it(`preserves ODT fonts, paragraph metadata and normalization with page margins: ${sample.name}`, async () => {
  const outputs: ReturnType<typeof inspect>[] = [];
  for (const margins of ["", String.raw`\margl731\margr181\margt37\margb0`]) {
    const rtf = sample.rtf.replace("\\rtf1", "\\rtf1\\paperw7001\\paperh10003" + margins + String.raw`\qc\li731\fi-181\ri37`), input = encode(rtf), files = new Map([["/input.rtf", input]]);
    assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
    outputs.push(inspect(files.get("/input.odt")!));
    assert.deepEqual(files.get("/input.rtf"), input);
  }
  assert.deepEqual([outputs[1]!.width, outputs[1]!.height], [12349, 17644]);
  assert.deepEqual(outputs[0]!.margins, {left: 2540, right: 2540, top: 2540, bottom: 2540});
  assert.deepEqual(outputs[1]!.margins, {left: 1289, right: 319, top: 65, bottom: 0});
  assert.deepEqual(outputs[1]!.parts, outputs[0]!.parts);
  assert.equal(outputs[1]!.styles, outputs[0]!.styles);
});

for (const name of ["left", "right-tight"]) for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds page-margined ODT I/O and preserves destination on ${mode} (${name})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(c => c.name === name)!, input = encode(sample.rtf), saved = encode("previous ODT"), scratch = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancel") controller.abort(failure);
      }
      const handle = await backing.open(...args); scratch.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks
    });
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      const actual = inspect(await readFuseFile(backing, "/input.odt"));
      assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
      assert.deepEqual(actual.margins, sample.margins);
    } else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("keeps synchronous ODT rejection atomic for every recorded margin", () => {
  for (const sample of cases) {
    const input = encode(sample.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
    assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
    assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
  }
});

it("keeps ODT margins separate across inputs and repeated empty sources", async () => {
  const fs = createMemoryFuseFileSystem(), names = ["margins-zero", "margins-empty", "margins-omitted", "margins-default-two-cm"];
  try {
    for (const name of names) await writeFuseFile(fs, `/${name}.rtf`, encode(cases.find(c => c.name === name)!.rtf));
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "odt", ...[...names, "margins-empty"].map(name => `/${name}.rtf`)]), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    for (const name of names) {
      const sample = cases.find(c => c.name === name)!, actual = inspect(await readFuseFile(fs, `/${name}.odt`));
      assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
      assert.deepEqual(actual.margins, sample.margins);
      assert.equal(actual.styles, sample.baselineStylesSHA256);
      assert.deepEqual(actual.parts, sample.baselineParts);
      assert.deepEqual(await readFuseFile(fs, `/${name}.rtf`), encode(sample.rtf));
    }
  } finally {await fs.destroy();}
});
