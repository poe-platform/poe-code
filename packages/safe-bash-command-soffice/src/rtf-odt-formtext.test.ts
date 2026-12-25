import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-odt-formtext/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  let body = "";
  const fields: {name: string | undefined; type: string | undefined; parameters: Record<string, string>; result: string}[] = [];
  const boundaries: string[] = [];
  let start: number | undefined;
  function walk(node: XmlElement) {
    if (node.name === "field:fieldmark-start") {
      assert.equal(start, undefined);
      fields.push({name: attr(node, "text:name"), type: attr(node, "field:type"), parameters: Object.fromEntries(node.children.map(child => [attr(child, "field:name")!, attr(child, "field:value")!])), result: ""});
      boundaries.push("start");
    } else if (node.name === "field:fieldmark-separator") {start = body.length; boundaries.push("separator");}
    else if (node.name === "field:fieldmark-end") {
      assert.notEqual(start, undefined);
      fields.at(-1)!.result = body.slice(start); start = undefined; boundaries.push("end");
    } else if (node.name === "text:s") body += " ".repeat(Number(attr(node, "text:c") ?? 1));
    else if (node.name === "text:tab") body += "\t";
    else if (node.name === "text:line-break") body += "\n";
    else for (const part of node.content) {
      if (part.kind === "element") walk(part);
      else if (part.kind === "text") body += part.text;
    }
  }
  walk(root);
  assert.equal(start, undefined);
  assert.deepEqual(boundaries, fields.flatMap(() => ["start", "separator", "end"]));
  return {fields, body, root};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: original RTF exports and
// independently authored controls exported to ODT and actually reopened.
// Editing only content.xml changed Alex to Ada on the reference reread.
// These records qualify field identity/current text, not names, prompts,
// defaults or page layout. Inputs are shared with the DOCX regression.
async function convert(input: Uint8Array, route: "async" | "file" | "command" = "async") {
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

for (const reference of references) it(`retains recorded RTF-to-ODT text fields: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-formtext/${reference.name}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const actual = inspect(await convert(input));
  assert.deepEqual(actual.fields.map(field => field.type), reference.types);
  assert.deepEqual(actual.fields.map(field => field.result), reference.types.map(() => reference.result));
  assert.equal(actual.body, reference.text);
  if (actual.fields.length) assert.equal(attr(actual.root, "xmlns:field"), "urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0");
});

const field = (cache: string, instruction = "FORMTEXT") => String.raw`{\field{\*\fldinst ${instruction}}{\fldrslt ${cache}}}`;
for (const route of ["file", "command"] as const) it(`retains editable populated and empty fields through ${route}`, async () => {
  const output = await convert(encode(String.raw`{\rtf1 Before ${field("Alex")}${field("")} After}`), route);
  assert.deepEqual(inspect(output).fields.map(field => field.result), ["Alex", ""]);
  const parts = readZipArchiveEntries(output), original = new Map(parts);
  const xml = decode(parts.get("content.xml"));
  assert.ok(xml.includes("Alex"));
  parts.set("content.xml", encode(xml.replace("Alex", "Ada")));
  const edited = createStoredZipArchive(Object.fromEntries(parts));
  for (const [name, bytes] of readZipArchiveEntries(edited)) if (name !== "content.xml") assert.deepEqual(bytes, original.get(name));
  assert.deepEqual(inspect(edited).fields.map(field => field.result), ["Ada", ""]);
  const files = new Map([["/edited.odt", edited]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/edited.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(decode(files.get("/edited.txt")).includes("Before Ada After"));
});

it("keeps adjacent, empty, styled and long results distinct", async () => {
  const cache = "a".repeat(16383) + "🚀<&";
  const output = await convert(encode(String.raw`{\rtf1 ${field("")}Before ${field(String.raw`{\b ${"a".repeat(16383)}}\u-10179?\u-8576?<&`)}${field("")}${field("Other")} After${field("")}\par SECOND.}`));
  const actual = inspect(output);
  assert.deepEqual(actual.fields.map(field => field.result), ["", cache, "", "Other", ""]);
  assert.equal(actual.body, `Before ${cache}Other AfterSECOND.`);
});

it("keeps an entirely empty field paragraph and whitespace-only results", async () => {
  assert.deepEqual(inspect(await convert(encode(String.raw`{\rtf1 ${field("")}}`))).fields.map(field => field.result), [""]);
  const output = await convert(encode(String.raw`{\rtf1\dntblnsbdb ${field("  ")}${field(String.raw`A{\b B}{\i C}`)}${field(" ")}}`));
  assert.deepEqual(inspect(output).fields.map(field => field.result), ["  ", "ABC", " "]);
});

it("leaves unsupported instructions as ordinary cached text", async () => {
  const instructions = ["FORMTEXT extra", "FORMTEXT".padEnd(300), "FORMTEXTunknown"];
  const actual = inspect(await convert(encode(String.raw`{\rtf1 ${instructions.map(instruction => field("Cache", instruction)).join("")}}`)));
  assert.deepEqual(actual.fields, []);
  assert.equal(actual.body, "Cache".repeat(instructions.length));
});

it("keeps text fields distinct from adjacent citations", async () => {
  const actual = inspect(await convert(encode(String.raw`{\rtf1 ${field("Alex")}${field("[Book]", "CITATION Book")}${field("")}}`)));
  assert.deepEqual(actual.fields.map(field => field.result), ["Alex", ""]);
  assert.equal(actual.body, "Alex[Book]");
});

it("retains an empty field paragraph after a page break", async () => {
  const output = await convert(encode(String.raw`{\rtf1 Before\par\page ${field("")}\par After}`));
  assert.deepEqual(inspect(output).fields.map(field => field.result), [""]);
});

it("preserves result styling and line, tab and escaped content", async () => {
  const {fields, root} = inspect(await convert(encode(String.raw`{\rtf1 Before ${field(String.raw`A{\b B}{\i C}\line \tab <&`)} After}`)));
  assert.deepEqual(fields.map(field => field.result), ["ABC\n\t<&"]);
  function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
  const nodes = [...elements(root)];
  const styles = new Map(nodes.filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  for (const [property, value, text] of [["fo:font-weight", "bold", "B"], ["fo:font-style", "italic", "C"]]) {
    assert.ok(nodes.some(node => node.name === "text:span" && [...elements(node)].map(child => child.text).join("") === text && styles.get(attr(node, "text:style-name"))?.children.some(child => attr(child, property!) === value)));
  }
});

for (const route of ["command", "file"] as const) for (const mode of ["exact limits", "input limit", "output limit", "pre-abort", "cancel input budget", "cancel output open", "output open"] as const)
it(`keeps text field limits and cancellation atomic: ${route} ${mode}`, async () => {
  const input = encode(String.raw`{\rtf1 Before ${field("Alex")}${field("")} After}`), saved = encode("previous ODT"), args = ["--convert-to", "odt", "/input.rtf"];
  const successful = new Map([["/input.rtf", input]]), successfulResult = await runSofficeCli(args, successful); assert.equal(successfulResult.exitCode, 0);
  const output = successful.get("/input.odt")!, backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode), handles = new Set<unknown>();
  let publishes = 0, outputOpens = 0, scheduled = false;
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {outputOpens++; if (mode === "output open") throw reason; if (mode === "cancel output open") controller.abort(reason);}
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {publishes++; return backing.publish!(...args);}
  };
  const inputBudget = {maxBytes: input.length, check() {if (mode === "cancel input budget" && !scheduled) {scheduled = true; controller.abort(reason);}}};
  // Existing command accounting includes the conversion notice and package.
  const limits = {maxInputBytes: input.length - (mode === "input limit" ? 1 : 0), maxOutputBytes: output.length + encode(successfulResult.stdout).length - (mode === "output limit" ? 1 : 0)};
  const sinks = {stdout: {async write() {}}, stderr: {async write(b: Uint8Array) {assert.fail(decode(b));}}};
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    if (mode === "pre-abort") controller.abort(reason);
    const operation = route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, inputBudget, limits, ...sinks}) : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal, inputBudget, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    if (mode === "exact limits") {
      assert.equal((await operation).exitCode, 0); assert.deepEqual(await readFuseFile(backing, "/input.odt"), output);
      assert.equal(publishes, 0, "buffered ODT uses writeFuseFile, not retained publish");
    } else {
      await assert.rejects(async () => operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError && error.message === (mode === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded") : error === reason);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
      assert.equal(publishes, 0);
      if (mode === "cancel input budget") {assert.equal(scheduled, true); assert.equal(outputOpens, 0);}
    }
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

// Actual WASM and pristine 9d preserve a 12pt paragraph marker when the
// FORMTEXT cache is 24pt. The cache does not own an authored empty PAR marker.
for (const sample of [
  {
    "id": "formtext-space-after-page",
    "rtf": "{\\rtf1 Before\\par\\page {\\field{\\*\\fldinst FORMTEXT}{\\fldrslt  }}\\par After}",
    "inputSHA256": "91f29a2c8d7ff10a76f1d31ebbf7e55a6e8e5d200074a42920c8aea9f2ea1d53",
    "paintedSize": "12pt",
    "body": "Before After"
  },
  {
    "id": "formtext-space-initial-page",
    "rtf": "{\\rtf1 \\page {\\field{\\*\\fldinst FORMTEXT}{\\fldrslt  }}\\par After}",
    "inputSHA256": "a047dec370bc65df667dff4057d4b78620a66dde6cbe8ae49c1f9d2de0d84ef0",
    "paintedSize": "12pt",
    "body": " After"
  },
  {
    "id": "formtext-space24-marker12-after-page",
    "rtf": "{\\rtf1 Before\\par\\page {\\field{\\*\\fldinst FORMTEXT}{\\fldrslt\\fs48  }}\\par After}",
    "inputSHA256": "001d5377dfc2e421961deadf68ff76b63d43d523f10b6f3451db21f64dadee8e",
    "paintedSize": "24pt",
    "body": "Before After"
  }
]) it(`keeps field-owned SP paragraphs separate from real PAR markers: ${sample.id}`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input), actual = inspect(output);
  assert.deepEqual(actual.fields.map(field => [field.type, field.result]), [["vnd.oasis.opendocument.field.FORMTEXT", " "]]);
  assert.equal(actual.body, sample.body);
  const paragraphs = actual.root.children.find(node => node.name === "office:body")!.children[0]!.children.flatMap(section => section.name === "text:section" ? section.children : [section]);
  assert.equal(paragraphs.length, 3);
  const paragraph = paragraphs[1]!;
  assert.deepEqual(paragraph.children.map(node => node.name), ["field:fieldmark-start", "field:fieldmark-separator",
    ...Array.from({length: sample.paintedSize === "24pt" ? 2 : 1}, () => "text:span"), "field:fieldmark-end"]);
  const styles = actual.root.children.find(node => node.name === "office:automatic-styles")!.children;
  const paintedSizes = (node: XmlElement, inherited?: string): (string | undefined)[] => {
    const style = styles.find(style => attr(style, "style:name") === attr(node, "text:style-name"));
    const properties = style?.children.find(node => node.name === "style:text-properties");
    const size = properties && attr(properties, "fo:font-size") || inherited;
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => size);
    return node.content.flatMap(child => child.kind === "element" ? paintedSizes(child, size) : child.kind === "text" ? [...child.text].map(() => size) : []);
  };
  assert.deepEqual(paragraph.children.flatMap(node => paintedSizes(node)), [sample.paintedSize], "painted field cache keeps its own size through nested metadata spans");
  assert.equal(attr(paragraph, "loext:marker-style-name"), undefined, "field cache cannot supply the real PAR marker");
});
