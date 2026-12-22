import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import cases from "./rtf-odt-page-break-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2 exports, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Keep the source bytes, artifact hashes, paragraph ownership and intentional empty pages.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = new Map(nodes.filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  return nodes.filter(node => node.name === "text:p").map(node => ({text: text(node), page: styles.get(attr(node, "text:style-name"))?.children.some(properties => attr(properties, "fo:break-before") === "page") ?? false}));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const sample of cases) it(`preserves recorded RTF page breaks in ODT: ${sample.name}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/source.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), sample.paragraphs);
  assert.deepEqual(files.get("/source.rtf"), original);
});

for (const mode of ["command", "file"] as const) it(`preserves repeated and trailing RTF breaks through the ${mode} API`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const name of ["repeat", "trailing", "plain"]) {
      const sample = cases.find(sample => sample.name === name)!, input = encode(sample.rtf);
      await writeFuseFile(fs, "/source.rtf", input);
      const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.rtf"];
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(inspect(await readFuseFile(fs, "/output/source.odt")), sample.paragraphs);
      assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    }
  } finally {await fs.destroy();}
});

for (const mode of ["success", "output limit", "cancellation", "output open"] as const) it(`keeps page-break conversion bounded and atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(sample => sample.name === "repeat")!, input = encode(sample.rtf), saved = encode("previous ODT");
  const handles = new Set<unknown>();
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
    await writeFuseFile(fs, "/source.rtf", input); await writeFuseFile(fs, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.rtf"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks});
    if (mode === "success") assert.equal((await pending).exitCode, 0);
    else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    const output = await readFuseFile(fs, "/source.odt");
    if (mode === "success") assert.deepEqual(inspect(output), sample.paragraphs);
    else assert.deepEqual(output, saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.odt", "source.rtf"]);
  } finally {await fs.destroy();}
});

it("keeps final-paragraph formatting and other ODT package members unchanged", async () => {
  let baseline: Map<string, Uint8Array> | undefined, lastParagraph: unknown;
  const canonical = (node: XmlElement): unknown => ({name: node.name, attributes: node.attributes.map(attr => [attr.name, attr.value]),
    content: node.content.map(child => child.kind === "element" ? canonical(child) : child.kind === "text" ? child.text : child.kind)});
  for (const sample of cases) {
    const files = new Map([["/source.rtf", encode(sample.rtf)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const parts = readZipArchiveEntries(files.get("/source.odt")!);
    const paragraphs = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))].filter(node => node.name === "text:p");
    const last = canonical(paragraphs.at(-1)!);
    if (!baseline) {baseline = parts; lastParagraph = last;}
    else {
      assert.deepEqual([...parts.keys()], [...baseline.keys()]);
      for (const [name, bytes] of baseline) if (name !== "content.xml") assert.deepEqual(parts.get(name), bytes, `${sample.name}: ${name}`);
      assert.deepEqual(last, lastParagraph, sample.name);
    }
  }
});
