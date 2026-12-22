import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import cases from "./rtf-odt-footer-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Reference hashes identify the exports; no reference runtime is needed in CI.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function inspect(output: Uint8Array, sample: typeof cases[number]) {
  const entries = readZipArchiveEntries(output);
  const content = decode(entries.get("content.xml"));
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  assert.deepEqual([...elements(parseXml(content, {retainContent: true}))].filter(node => node.name === "text:p").map(text), sample.body);
  assert.ok(!content.includes("FOOTER.") && !content.includes("HEADER."));
  const master = styles.find(node => node.name === "style:master-page");
  for (const kind of ["header", "footer"] as const) {
    const story = master?.children.find(node => node.name === `style:${kind}`);
    assert.deepEqual(story ? [...elements(story)].filter(node => node.name === "text:p").map(text) : [], sample[kind]);
  }
  if (sample.footer.length) {
    assert.ok(master);
    const page = styles.find(node => node.name === "style:page-layout" && attr(node, "style:name") === attr(master, "style:page-layout-name"))!;
    assert.ok(page, "master page must reference the footer page layout");
    const layout = page.children.find(node => node.name === "style:page-layout-properties")!;
    assert.equal(attr(layout, "fo:margin-bottom"), "36pt");
    const footer = page.children.find(node => node.name === "style:footer-style")!;
    const properties = footer.children.find(node => node.name === "style:header-footer-properties")!;
    assert.ok(Math.abs(Number(attr(properties, "fo:min-height")?.slice(0, -2)) - 20.6928) < 0.02);
    assert.ok(Math.abs(Number(attr(properties, "fo:margin-top")?.slice(0, -2)) - 17.856) < 0.02);
    assert.equal(attr(properties, "style:dynamic-spacing"), "true");
  }
  return entries;
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const sample of cases) it(`preserves recorded default RTF footer ownership in ODT: ${sample.name}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/source.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, sample);
  assert.deepEqual(files.get("/source.rtf"), original);
});

for (const mode of ["command", "file"] as const) it(`retains the footer through the ${mode} API`, async () => {
  const fs = createMemoryFuseFileSystem(), sample = cases.find(sample => sample.name === "footer")!, input = encode(sample.rtf);
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.rtf"];
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    inspect(await readFuseFile(fs, "/output/source.odt"), sample);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "output limit", "cancellation", "output open"] as const) it(`cleans up footer conversion on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(sample => sample.name === "footer")!, input = encode(sample.rtf), saved = encode("existing output");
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
    if (mode === "success") inspect(output, sample); else assert.deepEqual(output, saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.odt", "source.rtf"]);
  } finally {await fs.destroy();}
});

it("leaves the body and unrelated package parts byte-identical when adding a footer", async () => {
  for (const [before, after] of [["none", "footer"], ["header", "both"]]) {
    const outputs: Map<string, Uint8Array>[] = [];
    for (const name of [before, after]) {
      const sample = cases.find(sample => sample.name === name)!, files = new Map([["/source.rtf", encode(sample.rtf)]]);
      const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      outputs.push(readZipArchiveEntries(files.get("/source.odt")!));
    }
    assert.deepEqual([...outputs[0]!.keys()], [...outputs[1]!.keys()]);
    for (const [name, bytes] of outputs[0]!) if (name !== "styles.xml") assert.deepEqual(outputs[1]!.get(name), bytes, name);
    const header = (parts: Map<string, Uint8Array>) => [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))].find(node => node.name === "style:header");
    assert.deepEqual(header(outputs[1]!), header(outputs[0]!));
  }
});
