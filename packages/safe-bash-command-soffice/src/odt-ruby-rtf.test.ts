import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import {docxFontFamilies} from "./docx-run-font.js";
import recorded from "./fixtures/odt-ruby-rtf.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-ruby-pdf/${name}.odt`, import.meta.url)));
function inspect(rtf: string) {
  const instructions: string[] = [];
  for (let start = rtf.indexOf("{\\*\\fldinst"); start >= 0; start = rtf.indexOf("{\\*\\fldinst", start + 1)) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0);
    instructions.push(characters("{" + rtf.slice(start + "{\\*\\fldinst".length, end)).map(run => run.value).join("").trim());
  }
  return {instructions, runs: characters(rtf.replaceAll("{\\field", "X{\\field"))};
}
function characters(rtf: string) {
  const bytes = encode(rtf), parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>(), fonts = new Map<number, number>();
  const runs: (Extract<RtfTextStep, {kind: "text"}> & {family: string | undefined})[] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "font-write") fonts.set(event.index, event.value);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") runs.push({...event, family: docxFontFamilies[fonts.get(event.font) ?? 0]});
    step = parser.next(value);
  }
  return runs;
}

type Route = "command" | "file" | "async";
async function convert(input: Uint8Array, route: Route = "command") {
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    return decode(route === "async" ? files.get("/output/input.rtf")! : await readFuseFile(fs, "/output/input.rtf"));
  } finally {await fs.destroy();}
}

for (const route of ["command", "file", "async"] as const)
for (const reference of recorded.cases.filter(value => route === "command" || value.name === "next-body-center")) {
  it(`exports recorded editable ruby EQ fields: ${reference.name} (${route})`, async () => {
    const input = await fixture(reference.name);
    assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
    const rtf = await convert(input, route), {instructions, runs} = inspect(rtf);
    assert.deepEqual(instructions, reference.instructions);
    const fields = runs.filter(run => run.value === "X");
    assert.equal(fields.length, reference.instructions.length);
    for (const run of fields) {
      assert.equal(run.size, reference.baseSize);
      assert.equal(run.family, reference.baseFont);
    }
    const visible = characters(rtf).map(run => run.value).join("");
    assert.equal(visible, reference.name === "literal" ? "Before Basehint after\n" : reference.name === "next-body-plain" ? "Before Base after\n" : reference.name === "pair" ? "Before  between  after\n" : "Before  after\n");
  });
}

it("keeps synchronous RTF conversion explicitly unsupported without changing files", async () => {
  const input = await fixture("next-body-center"), saved = encode("previous RTF"), files = new Map([["/input.odt", input], ["/input.rtf", saved]]);
  const result = runSofficeCliSync(["--convert-to", "rtf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
  assert.deepEqual([...files], [["/input.odt", input], ["/input.rtf", saved]]);
});

function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
const ruby = (base: string, annotation: string) => `<text:ruby><text:ruby-base>${base}</text:ruby-base><text:ruby-text>${annotation}</text:ruby-text></text:ruby>`;
it("keeps adjacent pairs and paragraph boundaries separate across Unicode chunks", async () => {
  const annotation = "x".repeat(16383) + "🚀 {hint} \\ Ω";
  const rtf = await convert(document(`<text:p>Before ${ruby("Base", annotation)}${ruby("Other", "note")} after</text:p><text:p>${ruby("Last", "end")}</text:p>`));
  const {instructions} = inspect(rtf);
  assert.equal(instructions.length, 3);
  assert.ok(instructions[0]!.endsWith(`(${annotation}),Base)`));
  assert.ok(instructions[1]!.endsWith("(note),Other)"));
  assert.ok(instructions[2]!.endsWith("(end),Last)"));
  assert.equal(characters(rtf).map(run => run.value).join(""), "Before  after\n\n");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps ruby RTF export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await fixture("pair"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const outputLimit = encode(await convert(input)).length - 1;
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    await writeFuseFile(backing, "/input.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError && error.message === "Output byte limit exceeded" : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
