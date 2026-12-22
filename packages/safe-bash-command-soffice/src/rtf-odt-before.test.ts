import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import cases from "./rtf-odt-before-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)], styles = new Map(nodes.filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const text = (node: XmlElement): string => node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  const paragraphs = nodes.filter(node => node.name === "text:p").map(node => {
    const properties = styles.get(attr(node, "text:style-name"))?.children.find(node => node.name === "style:paragraph-properties");
    return {text: text(node), before: properties && attr(properties, "fo:margin-top"), after: properties && attr(properties, "fo:margin-bottom")};
  });
  return {parts, root, paragraphs};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const sample of cases) it(`preserves recorded RTF spacing before ODT paragraphs: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.paragraphs.map(p => p.text), ["FIRST.", "MIDDLE.", "LAST."]);
  for (const [index, paragraph] of actual.paragraphs.entries()) {
    const expected = parseFloat(sample.before[index]!) * 72;
    // The reference serializes inches after rounding to hundredths of a millimetre.
    assert.ok(Math.abs(parseFloat(paragraph.before ?? "0") - expected) < 0.02, JSON.stringify({paragraph, expected}));
    if (sample.before.some(value => value !== "0in")) assert.notEqual(paragraph.before, undefined, "reset paragraphs must carry zero");
    assert.equal(paragraph.after, undefined, "before spacing must not introduce after spacing");
  }
  assert.deepEqual(files.get("/input.rtf"), input);
  const plain = new Map([["/input.rtf", encode(cases.find(sample => sample.name === "plain")!.rtf)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], plain)).exitCode, 0);
  const baseline = inspect(plain.get("/input.odt")!);
  assert.deepEqual([...actual.parts.keys()], [...baseline.parts.keys()]);
  for (const [name, bytes] of baseline.parts) if (name !== "content.xml") assert.deepEqual(actual.parts.get(name), bytes, name);
  // Strip only the independently checked spacing styles and references. All text,
  // fonts, other paragraph properties and package members must remain identical.
  const spacingStyles = new Set([...elements(actual.root)].filter(node => node.name === "style:style" && node.children.length === 1 && node.children[0]!.name === "style:paragraph-properties" && node.children[0]!.attributes.length === 1 && attr(node.children[0]!, "fo:margin-top") !== undefined).map(node => attr(node, "style:name")));
  const canonical = (node: XmlElement): unknown => {
    if (node.name === "style:style" && spacingStyles.has(attr(node, "style:name"))) return undefined;
    return {name: node.name, attributes: node.attributes.filter(a => a.name !== "text:style-name" || !spacingStyles.has(a.value)).map(a => [a.name, a.value]), content: node.content.map(part => part.kind === "element" ? canonical(part) : part.kind === "text" ? part.text : part.kind).filter(part => part !== undefined)};
  };
  assert.deepEqual(canonical(actual.root), canonical(baseline.root));
});

for (const route of ["command", "file"] as const) it(`exposes RTF before-spacing resets through the ${route} API`, async () => {
  const fs = createMemoryFuseFileSystem(), input = encode(cases.find(sample => sample.name === "before-reset")!.rtf);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/output/input.odt")).paragraphs.map(p => p.before), ["12pt", "0pt", "12pt"]);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "output limit", "cancel", "output open"] as const) it(`keeps spaced ODT output atomic and closes bounded I/O on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases[1]!.rtf), saved = encode("previous ODT"), handles = new Set<unknown>();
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
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks});
    if (mode === "success") {
      assert.equal((await pending).exitCode, 0);
      assert.deepEqual(inspect(await readFuseFile(backing, "/input.odt")).paragraphs.map(p => p.before), ["0pt", "24pt", "0pt"]);
    } else {
      await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
