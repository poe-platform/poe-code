import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-odt-dropdown/expected.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return {
    fields: nodes.filter(node => node.localName === "fieldmark").map(node => ({
      type: attr(node, "type"), params: node.children.map(child => [attr(child, "name"), attr(child, "value")])
    })),
    paragraphs: nodes.filter(node => node.localName === "p").map(text)
  };
}
async function convert(input: Uint8Array, route: "command" | "async" | "file") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "async" ? files.get("/output/input.odt")! : await readFuseFile(fs, "/output/input.odt");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. These unchanged RTF inputs
// retain ordered choices and indices 1/2 in ODT; reference rereads show Sam/Taylor.
// Field names, default values, and ordinary font/paragraph layout are out of scope.
for (const reference of references) it(`retains editable RTF-to-ODT dropdown ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-odt-dropdown/${reference.name}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const actual = inspect(await convert(input, "command"));
  assert.deepEqual(actual.fields, reference.fields);
  assert.deepEqual(actual.paragraphs.filter(Boolean), reference.paragraphs);
});
for (const route of ["async", "file"] as const) it(`retains an ODT dropdown through the ${route} API`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-odt-dropdown/stale.rtf", import.meta.url)));
  assert.deepEqual(inspect(await convert(input, route)).fields, references[2]!.fields);
});

it("rejects synchronous ODT conversion without replacing an existing output", () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-odt-dropdown/stale.rtf", import.meta.url)));
  const saved = Uint8Array.of(1, 2, 3), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.equal(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files).exitCode, 1);
  assert.deepEqual(files.get("/input.odt"), saved);
});


it("keeps choices and selections separate across inputs", async () => {
  const files = new Map(references.map(reference => [`/${reference.name}.rtf`, new Uint8Array(readFileSync(new URL(`./fixtures/rtf-odt-dropdown/${reference.name}.rtf`, import.meta.url)))]));
  const result = await runSofficeCli(["--convert-to", "odt", ...files.keys(), "/dropdown.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const reference of references) assert.deepEqual(inspect(files.get(`/${reference.name}.odt`)!).fields, reference.fields);
});

for (const mode of ["success", "input limit", "output limit", "cancellation", "output open"] as const) it(`keeps dropdown output atomic and cleans up on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-odt-dropdown/stale.rtf", import.meta.url)));
  const saved = new TextEncoder().encode("existing output"), handles = new Set<unknown>();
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
      limits: mode === "input limit" ? {maxInputBytes: 8} : mode === "output limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    if (mode === "success") assert.equal((await pending).exitCode, 0);
    else await assert.rejects(pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    const output = await readFuseFile(fs, "/source.odt");
    if (mode === "success") assert.deepEqual(inspect(output).fields, references[2]!.fields); else assert.deepEqual(output, saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.odt", "source.rtf"]);
  } finally {await fs.destroy();}
});

it("preserves adjacent fields, empty choices and escaped Unicode across parser chunks", async () => {
  const label = "x".repeat(1023) + "😀&\"<>";
  const rtfLabel = "x".repeat(1023) + String.raw`\u-10179?\u-8704?&"<>`;
  const field = (selection: number) => String.raw`{\field{\*\fldinst FORMDROPDOWN {\*\formfield{\fftype2\ffres${selection}{\*\ffl }{\*\ffl ${rtfLabel}}}}}{\fldrslt STALE}}`;
  const input = new TextEncoder().encode(String.raw`{\rtf1 ${field(0)}${field(1)}\par After.}`);
  const result = inspect(await convert(input, "async"));
  assert.deepEqual(result.fields, [0, 1].map(selection => ({type: "vnd.oasis.opendocument.field.FORMDROPDOWN", params: [
    ["Dropdown_ListEntry", ""], ["Dropdown_ListEntry", label], ["Dropdown_Selected", String(selection)]
  ]})));
  assert.deepEqual(result.paragraphs, ["", "After."]);
});
