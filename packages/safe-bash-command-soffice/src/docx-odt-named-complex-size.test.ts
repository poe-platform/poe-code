import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-named-complex-size/${name}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))].filter(node => node.localName === "style");
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...common, ...nodes.filter(node => node.localName === "style")];
  const body = nodes.find(node => node.localName === "body")!;
  const effect = common.find(node => attr(node, "display-name") === "Effect")!;
  const child = common.find(node => attr(node, "display-name") === "Child");
  const binding = [...elements(body)].find(node => node.localName === "span" && attr(node, "style-name") === attr(child ?? effect, "name"))!;
  const inner = binding.children.find(node => node.localName === "span")!;
  const automatic = styles.find(node => attr(node, "name") === attr(inner, "style-name"))!;
  return {common, styles, body, effect, child, binding, automatic};
}

// Recorded LibreOfficeDev 24.8.8.0.0 Emscripten exports keep the complex
// size on Effect. Editing only that size changes inherited/Child text;
// explicit 24pt and 12pt overrides stay independent.
for (const mode of ["inherited", "child", "direct-same", "direct-off"]) it(`keeps named BODY complex size editable: ${mode}`, async () => {
  const source = input(mode), saved = source.slice();
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  const {common, styles, body, effect, child, binding, automatic} = inspect(files.get("/source.odt")!);
  const property = effect.children.find(node => node.localName === "text-properties");
  assert.ok(property, "Effect must own its authored complex size");
  assert.deepEqual(property.attributes.map(a => [a.name, a.value]), [
    ["style:font-size-complex", "24pt"]
  ]);
  const direct = mode === "direct-same" ? "24pt" : mode === "direct-off" ? "12pt" : undefined;
  if (mode === "child") {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(effect, "name"));
    assert.equal(child.children.length, 0);
  }
  assert.equal(text(body), "ABC אבג 123 Normal");
  assert.equal(text(binding), "ABC אבג 123");
  const run = automatic.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(run, "font-size-complex"), direct, "direct-same remains an explicit override");
  assert.equal(attr(run, "font-family-asian"), "Arial");
  assert.equal(attr(run, "font-family-complex"), "DejaVu Sans");
  assert.equal(attr(run, "font-weight-complex"), "normal");
  assert.equal(attr(run, "font-style-complex"), "normal");
  assert.equal(attr(run, "font-family"), "Arial");
  assert.equal(attr(run, "font-size"), "18pt");
  function effective(style: XmlElement | undefined): string | undefined {
    if (!style) return undefined;
    const own = style.children.find(node => node.localName === "text-properties");
    return (own && attr(own, "font-size-complex")) ?? effective(common.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  const resolved = () => effective(automatic) ?? effective(common.find(style => attr(style, "name") === attr(binding, "style-name")));
  assert.equal(resolved(), direct ?? "24pt");
  const normal = [...elements(body)].find(node => node.localName === "span" && text(node) === " Normal")!;
  const normalStyle = styles.find(node => attr(node, "name") === attr(normal, "style-name"))!;
  assert.equal(effective(normalStyle), undefined);
  common[common.indexOf(effect)] = {...effect, children: [{...property,
    attributes: property.attributes.map(a => ({...a, value: "12pt"}))
  }]};
  assert.equal(resolved(), direct ?? "12pt", "inherited/Child text must respond to the common-style edit");
  assert.equal(effective(normalStyle), undefined, "the Normal run stays independent");
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const root = parseXml(decode(parts.get("styles.xml")), {retainContent: true});
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const serialize = (node: XmlElement, selected = false): string => {
    selected ||= attr(node, "display-name") === "Effect";
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(selected && a.name === "style:font-size-complex" ? "12pt" : a.value)}"`).join("")}>${node.content.map(part => part.kind === "element" ? serialize(part, selected) : escape(part.text)).join("")}</${node.name}>`;
  };
  parts.set("styles.xml", encode(serialize(root)));
  const edited = inspect(createStoredZipArchive(Object.fromEntries(parts)));
  assert.equal(attr(edited.effect.children[0]!, "font-size-complex"), "12pt");
  assert.equal(attr(edited.automatic.children[0]!, "font-size-complex"), direct);
  assert.equal(attr(edited.automatic.children[0]!, "font-size"), "18pt");
  assert.equal(text(edited.body), text(body));
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps named complex-size style output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input("child"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:font-size-complex="24pt"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", source); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = await readFuseFile(backing, "/source.odt");
      const files = new Map([["/source.docx", source]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(output, files.get("/source.odt"), "file and command outputs must be byte-identical");
      const {effect, automatic, body} = inspect(output);
      assert.equal(attr(effect.children[0]!, "font-size-complex"), "24pt");
      assert.equal(attr(automatic.children[0]!, "font-size-complex"), undefined);
      assert.equal(text(body), "ABC אבג 123 Normal");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
