import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-automatic-color/${name}.docx`, import.meta.url)));
const cellFixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-automatic-color/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const content = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  // Automatic content styles take precedence over same-name styles.xml entries.
  const styles = [...elements(content), ...elements(parseXml(decode(parts.get("styles.xml"))))].filter(node => node.localName === "style");
  function properties(name?: string): Record<string, string> {
    const style = styles.find(node => attr(node, "name") === name);
    if (!style) return {};
    return {...properties(attr(style, "parent-style-name")), ...Object.fromEntries(style.children.find(node => node.localName === "text-properties")?.attributes.map(attribute => [attribute.localName, attribute.value]) ?? [])};
  }
  const runs: {text: string; color: string | undefined; automatic: boolean; font: string | undefined; size: string | undefined}[] = [];
  function text(node: XmlElement): string {
    if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
    return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  }
  function visit(node: XmlElement, inherited: Record<string, string> = {}) {
    const own = properties(attr(node, "style-name")), active = {...inherited, ...own};
    if (node.localName === "span" && !node.children.some(child => child.localName === "span")) {
      const automatic = active["use-window-font-color"] === "true";
      if (automatic) assert.equal(own.color, undefined, "automatic run must not freeze its paint color");
      runs.push({text: text(node), color: automatic ? undefined : active.color?.toLowerCase(), automatic, font: active["font-family"], size: active["font-size"]});
    } else for (const child of node.children) visit(child, active);
  }
  visit([...elements(content)].find(node => node.localName === "body")!);
  return runs;
}

// Recorded LibreOffice WASM converter 2.7.2: cyan → red paragraph edits change
// automatic black text to white; explicit black/white remain fixed. Before/After
// stay black. These exact eight source fixtures include named character styles.
for (const [name, automatic, color] of [
  ["omitted", true, undefined], ["auto", true, undefined],
  ["black", false, "#000000"], ["white", false, "#ffffff"],
  ["style-auto", true, undefined], ["style-black", false, "#000000"],
  ["style-white", false, "#ffffff"], ["auto-over-black", true, undefined]
] as const) it(`preserves editable automatic body text color (${name})`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const output = files.get("/source.odt")!, runs = inspect(output);
  assert.deepEqual(runs.map(({text, automatic, color}) => ({text, automatic, color})), [
    {text: "Before", automatic: false, color: "#000000"},
    {text: "Automatic color sample", automatic, color},
    {text: "After", automatic: false, color: "#000000"}
  ]);
  for (const run of runs) {assert.equal(run.font, "Arial"); assert.equal(run.size, "12pt");}
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), output);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  } finally {await fs.destroy();}
});

// Recorded LibreOffice WASM 2.7.2: automatic cell text follows the table
// backdrop (black on cyan, white after a red edit); the opaque green cell stays
// white. Named/direct black and direct white remain fixed on both backgrounds.
for (const [name, automatic, color] of [
  ["default-none", true, undefined], ["explicit-auto", true, undefined],
  ["default-auto", true, undefined], ["named-auto", true, undefined],
  ["auto-over-black", true, undefined], ["named-black", false, "#000000"],
  ["explicit-black", false, "#000000"], ["explicit-white", false, "#ffffff"]
] as const) it(`preserves editable automatic table-cell text color (${name})`, async () => {
  const input = cellFixture(name), original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/source.odt"), runs = inspect(output);
    assert.deepEqual(runs.map(({text, automatic, color}) => ({text, automatic, color})), [
      {text: "Before", automatic: false, color: "#000000"},
      {text: "Target cell", automatic, color},
      {text: "Fixed green", automatic, color},
      {text: "After", automatic: false, color: "#000000"}
    ]);
    for (const run of runs) {assert.equal(run.font, "Times New Roman"); assert.equal(run.size, "12pt");}
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))];
    assert.deepEqual(nodes.filter(node => node.localName === "table" || node.localName === "table-cell").map(node => {
      const style = nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!;
      return attr(style.children.find(child => child.localName === `${node.localName}-properties`)!, "background-color")?.toLowerCase() ?? "transparent";
    }), ["#00ffff", "transparent", "#007f00"]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  } finally {await fs.destroy();}
});

it("keeps adjacent automatic and fixed black runs distinct without explicit defaults", async () => {
  const cases = [["Fixed", "000000"], ["Automatic", "auto"], ["Black", "000000"], ["Default", undefined]] as const;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:shd w:val="clear" w:fill="00FFFF"/></w:pPr>${cases.map(([text, color]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${color ? `<w:color w:val="${color}"/>` : ""}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]), original = input.slice();
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(inspect(files.get("/source.odt")!).map(({text, automatic, color}) => ({text, automatic, color})), cases.map(([text, color]) => ({text, automatic: color !== "000000", color: color === "000000" ? "#000000" : undefined})));
});

for (const scope of ["body", "cell"] as const) for (const mode of ["command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps automatic text metadata bounded and output atomic (${scope}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = (scope === "body" ? fixture : cellFixture)("auto-over-black"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", metadata = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('"automaticTextColor":true')) {
      metadata = true;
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
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.equal(inspect(await readFuseFile(backing, "/source.odt"))[1]!.automatic, true);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(metadata);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
