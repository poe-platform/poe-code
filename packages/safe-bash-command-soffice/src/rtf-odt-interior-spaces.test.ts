import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-interior-spaces.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function inspect(bytes: Uint8Array) {
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml")), {retainContent: true});
  function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
  const nodes = [...elements(root)];
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1))
    : node.name === "text:tab" ? "\t" : node.name === "text:line-break" ? "\n"
    : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  assert.ok(!nodes.some(node => node.attributes.some(a => a.name === "text:style-name" && a.value === "Source_20_Text")), "whitespace carriers must retain the authored font");
  return nodes.filter(node => node.name === "text:p").map(text);
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const sample of recorded.records) it(`matches recorded WASM ordinary ODT spaces: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), sample.paragraphs);
  assert.deepEqual(files.get("/input.rtf"), encode(sample.rtf));
});

for (const [body, expected] of [
  ["Alpha {\\b  }Beta", "Alpha  Beta"],
  ["Alpha{\\b  } Beta", "Alpha  Beta"],
  ["Alpha\\u32?\\'20Beta", "Alpha  Beta"],
  ["Alpha {\\field{\\*\\fldinst HYPERLINK \"https://example.test\"}{\\fldrslt  Beta}}", "Alpha  Beta"],
  ["Alpha  Beta   Gamma", "Alpha  Beta   Gamma"],
  [" Alpha  Beta", " Alpha  Beta"],
] as const) it(`preserves interior spaces across decoded runs: ${body}`, async () => {
  const files = new Map([["/input.rtf", encode(`{\\rtf1\\ansi\\dntblnsbdb ${body}\\par}`)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), [expected]);
});

for (const route of ["command", "file"] as const) it(`retains repeated ODT spaces through ${route}`, async () => {
  const sample = recorded.records[1]!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/input.odt")), sample.paragraphs);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("keeps synchronous repeated-space ODT rejection atomic", () => {
  const input = encode(recorded.records[0]!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});

it("keeps ordinary HTML whitespace collapsing", async () => {
  const files = new Map([["/input.html", encode("<p>Alpha   Beta</p>")]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.html"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!), ["Alpha Beta"]);
});

it("keeps plain hyperlinks unstyled when their label contains repeated spaces", async () => {
  const input = encode(String.raw`{\rtf1\ansi\dntblnsbdb {\field{\*\fldinst HYPERLINK "https://example.test"}{\fldrslt Alpha  Beta}}\par}`);
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const bytes = files.get("/input.odt")!, parts = readZipArchiveEntries(bytes);
  assert.deepEqual(inspect(bytes), ["Alpha  Beta"]);
  function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
  const content = parseXml(new TextDecoder().decode(parts.get("content.xml"))), styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml"))))];
  const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
  const links = [...elements(content)].filter(node => node.name === "text:a");
  assert.equal(links.length, 1);
  for (const state of ["text:style-name", "text:visited-style-name"]) {
    const style = styles.find(node => attr(node, "style:name") === attr(links[0]!, state));
    assert.ok(style);
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:color"), "#000000");
    assert.equal(attr(properties, "style:text-underline-style"), "none");
  }
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds repeated-space ODT I/O and keeps output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const sample = recorded.records[1]!, input = encode(sample.rtf), saved = encode("previous ODT");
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
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      assert.deepEqual(inspect(await readFuseFile(backing, "/input.odt")), sample.paragraphs);
    } else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    }
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
