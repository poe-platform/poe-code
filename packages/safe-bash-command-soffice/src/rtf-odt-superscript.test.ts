import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-superscript.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function characters(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const styles = new Map([...elements(root)].filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const read = (node: XmlElement, position = "0% 100%", size?: string): (string | undefined)[][] => {
    const properties = styles.get(attr(node, "text:style-name"))?.children.find(node => node.name === "style:text-properties");
    position = properties && attr(properties, "style:text-position") || position;
    size = properties && attr(properties, "fo:font-size") || size;
    const tokens = (text: string) => [...text].map(character => [character, position, size]);
    if (node.name === "text:s") return tokens(" ".repeat(Number(attr(node, "text:c") ?? 1)));
    if (node.name === "text:tab") return tokens("\t");
    if (node.name === "text:line-break") return tokens("\n");
    return node.content.flatMap(child => child.kind === "element" ? read(child, position, size) : child.kind === "text" ? tokens(child.text) : []);
  };
  return [...elements(root)].filter(node => node.name === "text:p").map(node => read(node));
}
function check(bytes: Uint8Array, sample: typeof recorded.cases[number]) {
  assert.deepEqual(characters(bytes), sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(character => [character, run.position, run.size]))));
}
const args = ["--headless", "--convert-to", "odt", "/input.rtf"];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

// Compact recorded WASM exports; no live reference tool in the test suite.
for (const sample of recorded.cases) it(`retains recorded ODT superscript scope and authored size: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.odt")!, sample);
  assert.deepEqual(files.get("/input.rtf"), input);
});

it("retains superscript independently of font size, plain resets and nested groups", async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\fs24 A{\super B{\fs36 C}\plain D}E\fs14 F\par\plain G}`);
  const files = new Map([["/input.rtf", input]]), result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(characters(files.get("/input.odt")!), [
    [["A", "0% 100%", "12pt"], ["B", "super 58%", "12pt"], ["C", "super 58%", "18pt"], ["D", "0% 100%", "12pt"], ["E", "0% 100%", "12pt"], ["F", "0% 100%", "7pt"]],
    [["G", "0% 100%", "12pt"]]
  ]);
});

// The reference importer loses text for these unflushed top-level forms.
// Keep all source text rather than reproducing that unrelated reference defect.
for (const body of [String.raw`\super BEFORE SAMPLE AFTER.`, String.raw`\super BEFORE {\nosupersub SAMPLE} AFTER.`])
it(`preserves complete text when superscript reaches a paragraph reset: ${body}`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\fs24 ${body}\par\pard\plain SECOND.}`);
  const files = new Map([["/input.rtf", input]]), result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = characters(files.get("/input.odt")!);
  assert.deepEqual(actual.map(p => p.map(c => c[0]).join("")), ["BEFORE SAMPLE AFTER.", "SECOND."]);
  assert.ok(actual[1]!.every(c => c[1] === "0% 100%" && c[2] === "12pt"));
});

for (const route of ["command", "file"] as const) it(`exposes ODT superscript through the ${route} API`, async () => {
  const sample = recorded.cases.find(c => c.name.endsWith("group-mixed-off"))!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/input.odt"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("keeps synchronous ODT rejection atomic", () => {
  const input = encode(recorded.cases[0]!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(args, files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds superscript ODT I/O and preserves the destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = recorded.cases[0]!, input = encode(sample.rtf), saved = encode("previous ODT"), handles = new Set<unknown>();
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
    const operation = runSofficeFileCli(args, {filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks});
    if (mode === "success") {assert.equal((await operation).exitCode, 0); check(await readFuseFile(backing, "/input.odt"), sample);}
    else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);}
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
