import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-link-style.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.name === "text:tab" ? "\t" : node.name === "text:line-break" ? "\n" : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), content = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const styles = parseXml(decode(parts.get("styles.xml")), {retainContent: true});
  return {parts, links: [...elements(content)].filter(n => n.name === "text:a"),
    paragraphs: [...elements(content)].filter(n => n.name === "text:p").map(text),
    common: styles.children.find(n => n.name === "office:styles")!.children.filter(n => n.name === "style:style")};
}
function check(bytes: Uint8Array, sample: typeof recorded.cases[number]) {
  const actual = inspect(bytes);
  assert.deepEqual(actual.paragraphs, sample.paragraphs);
  assert.deepEqual(actual.links.map(n => ({uri: attr(n, "xlink:href"), text: text(n)})), sample.links);
  for (const link of actual.links) for (const state of ["text:style-name", "text:visited-style-name"]) {
    const style = actual.common.find(n => attr(n, "style:name") === attr(link, state));
    assert.ok(style, `${state} must resolve to a common character style in styles.xml`);
    assert.equal(attr(style, "style:family"), "text");
    const properties = style.children.find(n => n.name === "style:text-properties")!;
    for (const [name, value] of Object.entries(recorded.commonLinkProperties)) assert.equal(attr(properties, name), value);
  }
  // The repair changes only the anchor references and adds one common style.
  const linkStyles = new Set(actual.links.map(n => attr(n, "text:style-name")));
  const tree = (node: XmlElement): unknown => node.name === "style:style" && linkStyles.has(attr(node, "style:name")) ? []
    : [node.name, node.attributes.filter(a => node.name !== "text:a" || a.name !== "text:style-name" && a.name !== "text:visited-style-name"),
      node.content.flatMap(c => c.kind === "element" ? [tree(c)] : c.kind === "text" ? [c.text] : [])];
  const flatten = (value: unknown): unknown[] => Array.isArray(value) ? value.flatMap(flatten) : [value];
  assert.deepEqual([...actual.parts.keys()].sort(), Object.keys(sample.baselineParts).sort());
  for (const [name, baseline] of Object.entries(sample.baselineParts)) {
    const part = actual.parts.get(name)!;
    if (name === "content.xml" || name === "styles.xml") assert.deepEqual(flatten(tree(parseXml(decode(part), {retainContent: true}))), flatten(tree(parseXml(baseline, {retainContent: true}))), name);
    else assert.equal(hash(part), baseline, name);
  }
  if (!sample.links.length) assert.equal(hash(bytes), sample.baselineSHA256);
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

// Compact recorded WASM observations; no reference process or navigation in tests.
for (const sample of recorded.cases) it(`preserves recorded plain ODT hyperlink appearance: ${sample.name}`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not navigate hyperlinks");});
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.odt")!, sample);
  assert.deepEqual(files.get("/input.rtf"), original);
  assert.equal(fetch.mock.callCount(), 0);
});

for (const route of ["command", "file"] as const) it(`keeps separate ODT link ownership through ${route}`, async () => {
  const sample = recorded.cases[1]!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/output/input.odt"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const sample of recorded.controls) it(`leaves authored ODT hyperlink styling unchanged: ${sample.name}`, async () => {
  const files = new Map([["/input.rtf", encode(sample.rtf)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(hash(files.get("/input.odt")!), sample.baselineSHA256);
});

it("keeps synchronous ODT link conversion rejection atomic", () => {
  const input = encode(recorded.cases[0]!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("asynchronous runSofficeCli API"));
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});

for (const mode of ["input limit", "output limit", "cancel", "output open"] as const)
it(`cleans up ODT hyperlink conversion and preserves destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(recorded.cases[0]!.rtf), saved = encode("previous ODT"), handles = new Set<unknown>();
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
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks}), error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
