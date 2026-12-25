import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedRtfText} from "./retained-rtf.js";
import recorded from "./fixtures/rtf-odt-explicit-tabs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(xml: string) {
  const root = parseXml(xml, {retainContent: true}), nodes = [...elements(root)];
  const fonts = new Map(nodes.filter(n => n.name === "style:font-face").map(n => [attr(n, "style:name"), attr(n, "svg:font-family")]));
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const read = (node: XmlElement, inherited: Record<string, string> = {}): {text: string; properties: Record<string, string>}[] => {
    const properties = {...inherited}, style = styles.get(attr(node, "text:style-name"));
    // Implicit CTL defaults have their own coverage; these older records
    // compare authored Western text while testing paragraph tab stops.
    for (const a of style?.children.find(n => n.name === "style:text-properties")?.attributes ?? [])
      if (["style:font-family-complex", "style:font-size-complex", "style:font-style-complex"].includes(a.name))
        assert.equal(a.value, a.name === "style:font-family-complex" ? "Noto Sans" : a.name === "style:font-size-complex" ? "12pt" : "normal");
      else properties[a.name] = a.value;
    const token = (text: string) => {
      const authored = {...properties};
      if (authored["style:font-name"] !== undefined) {
        assert.ok(fonts.has(authored["style:font-name"]), "physical font reference is declared");
        if (authored["fo:font-family"] !== undefined) assert.equal(fonts.get(authored["style:font-name"]), authored["fo:font-family"], "physical font reference preserves the authored family");
        delete authored["style:font-name"];
      }
      return {text, properties: authored};
    };
    if (node.name === "text:tab") return [token("\t")];
    if (node.name === "text:line-break") return [token("\n")];
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => token(" "));
    return node.content.flatMap(c => c.kind === "element" ? read(c, properties) : c.kind === "text" ? [...c.text].map(token) : []);
  };
  return nodes.filter(n => n.name === "text:p").map(node => {
    const properties = styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties");
    return {characters: read(node), attributes: properties?.attributes ?? [], stops: (properties?.children.find(n => n.name === "style:tab-stops")?.children ?? []).map(n => Object.fromEntries(n.attributes.map(a => [a.localName, a.value])))};
  });
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const sample of recorded.records) it(`preserves recorded authored ODT paragraph stops: ${sample.id}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(files.get("/input.rtf"), input);
  const parts = readZipArchiveEntries(files.get("/input.odt")!), actual = inspect(new TextDecoder().decode(parts.get("content.xml"))), before = inspect(sample.before.xml);
  // Check the restored blank page separately from the authored-stop matrix.
  if (sample.id === "page-first-authored-stops") {
    assert.deepEqual(actual.shift(), {characters: [], attributes: [], stops: []});
    assert.equal(actual[0]!.attributes.find(a => a.name === "fo:break-before")?.value, "page");
    actual[0]!.attributes = actual[0]!.attributes.filter(a => a.name !== "fo:break-before");
  }
  assert.deepEqual(actual.map(p => p.stops), sample.expectedStops);
  if (sample.id === "authored-empty-paragraph") {
    const root = parseXml(new TextDecoder().decode(parts.get("content.xml")));
    const body = [...elements(root)].find(n => n.name === "office:text")!;
    assert.equal(body.children.length, 1);
    assert.equal(body.children[0]!.name, "text:p");
    assert.deepEqual(body.children[0]!.children.map(n => n.name), ["text:span"]);
    const marker = body.children[0]!.children[0]!;
    assert.deepEqual(marker.content, [], "font metadata must not add text to the empty paragraph");
    const nodes = [...elements(root)];
    const style = nodes.find(n => n.name === "style:style" && attr(n, "style:name") === attr(marker, "text:style-name"))!;
    const properties = style.children[0]!;
    assert.equal(properties.name, "style:text-properties");
    assert.deepEqual(properties.attributes.map(a => a.name).sort(), ["fo:font-size", "style:font-name"]);
    assert.equal(attr(properties, "fo:font-size"), "12pt");
    const font = nodes.find(n => n.name === "style:font-face" && attr(n, "style:name") === attr(properties, "style:font-name"))!;
    assert.equal(attr(font, "svg:font-family"), "Times New Roman");
  }
  assert.deepEqual(actual.map(({characters, attributes}) => ({characters, attributes})), before.map(({characters, attributes}) => ({characters, attributes})));
  // Only this exact image record admits a PNG; full ownership is checked in rtf-odt-png.test.ts.
  const bodyPNG = sample.id === "picture-first-authored-stops";
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(sample.before.parts), ...(bodyPNG ? ["Pictures/image-1.png"] : [])].sort());
  for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "content.xml" && !(bodyPNG && name === "META-INF/manifest.xml")) assert.equal(hash(parts.get(name)!), digest, name);
});

for (const route of ["command", "file"] as const) for (const name of ["surrogate-split-by-late-stop", "sixty-five-distinct-stops-no-tab", "fractional-point-stop721"])
it(`preserves authored stops through ${route}: ${name}`, async () => {
  const sample = recorded.records.find(c => c.id === name)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.odt"));
    assert.deepEqual(inspect(new TextDecoder().decode(parts.get("content.xml"))).map(p => p.stops), sample.expectedStops);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const control of recorded.retainedControls)
for (const mode of ["plain", "pdf", "html", "docx"] as const)
it(`advances retained authored-tab/group metadata in ${mode}: ${control.id}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  let checks = 0;
  Object.defineProperty(signal, "throwIfAborted", {value() {if (++checks === 10000) throw new Error("metadata did not advance");}});
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1), input = encode(control.rtf);
  try {
    const at = await storage.append(input), retained = new RetainedRtfText(storage, signal);
    const snapshot = await retained.retain(at, input.length, mode === "pdf", mode === "html", mode === "docx");
    let text = ""; for await (const chunk of retained.stream(snapshot)) text += new TextDecoder().decode(chunk);
    const expected = control.expected.find(c => c.mode === mode)!;
    assert.equal(text, expected.text);
    const styles = []; for await (const style of retained.styles(snapshot, 0)) styles.push(style);
    assert.equal(styles.length, expected.styles.length);
    assert.partialDeepStrictEqual(styles, expected.styles.map(style => ({sourceFontFamily: undefined, pageField: undefined, rtfNoLigatures: undefined, color: undefined, documentField: undefined, verticalAlign: undefined, ...style})));
    assert.deepEqual(new Uint8Array(await storage.read(at, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});

it("keeps authored-stop sync ODT rejection atomic", () => {
  const input = encode(recorded.records.find(c => c.id === "fractional-point-stop721")!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(files.get("/input.odt"), saved);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds authored-stop ODT I/O on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const sample = recorded.records.find(c => c.id === "fractional-point-stop721")!, input = encode(sample.rtf), saved = encode("previous ODT");
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {if (mode === "output open") throw failure; if (mode === "cancel") controller.abort(failure);}
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      const parts = readZipArchiveEntries(await readFuseFile(backing, "/input.odt"));
      assert.deepEqual(inspect(new TextDecoder().decode(parts.get("content.xml"))).map(p => p.stops), sample.expectedStops);
    } else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);}
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
