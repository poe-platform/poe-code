import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-story-ruby.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-ruby-stories/${name}.docx`, import.meta.url)));
function inspect(rtf: string) {
  const bytes = encode(rtf), parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: {story: string; run: Extract<RtfTextStep, {kind: "text"}>}[] = [];
  let story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") runs.push({story, run: event});
    step = parser.next(value);
  }
  return runs;
}
async function convert(input: Uint8Array, route: "async" | "file" | "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "rtf", "/input.docx"];
  if (route === "async") {
    const files = new Map([["/input.docx", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return decode(files.get("/input.rtf"));
  }
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return decode(await readFuseFile(fs, "/input.rtf"));
  } finally {await fs.destroy();}
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM EQ fields and source hashes,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Reopening these RTFs retains
// editable w:ruby in the default header/footer relationship, not in the body.
for (const reference of references) it(`exports editable ${reference.name} ruby in its RTF story`, async () => {
  const input = fixture(reference.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
  const rtf = await convert(input, "async");
  const text = (runs: ReturnType<typeof inspect>, story: string) => runs.filter(item => item.story === story).map(item => item.run.value).join("").trim();
  const visible = inspect(rtf);
  assert.equal(text(visible, reference.kind), reference.instruction ? "Before  after" : "Before Base after");
  assert.equal(text(visible, "body"), "Body marker.");
  assert.equal(text(visible, reference.kind === "header" ? "footer" : "header"), "");
  assert.equal(rtf.split("\\fldinst EQ ").length - 1, reference.instruction ? 1 : 0);
  if (reference.instruction) {
    const expected = inspect(`{\\rtf1 ${reference.instruction}}`).map(item => item.run.value).join("");
    assert.equal(text(inspect(rtf.replace("{\\*\\fldinst ", "{")), reference.kind), `Before ${expected} after`);
  }
});
for (const route of ["file", "command"] as const) it(`exports header and footer ruby through the ${route} API`, async () => {
  const kind = route === "file" ? "header" : "footer";
  const output = await convert(fixture(`${kind}-center`), route);
  assert.ok(output.includes("\\fldinst EQ "));
  assert.equal(inspect(output).filter(item => item.story === kind).map(item => item.run.value).join("").trim(), "Before  after");
});

it("keeps consecutive story ruby pairs, mixed base styles and escaped annotation text separate", async () => {
  const parts = readZipArchiveEntries(fixture("header-center"));
  const source = decode(parts.get("word/header1.xml"));
  const start = source.indexOf("<w:ruby>"), end = source.indexOf("</w:ruby>", start) + "</w:ruby>".length;
  assert.ok(start >= 0 && end > start);
  const first = source.slice(start, end).replace(">hint<", ">é漢{}\\<").replace(">Base<", ">Bold<").replace("<w:rubyBase><w:r><w:rPr>", '<w:rubyBase><w:r><w:rPr><w:b/><w:highlight w:val="yellow"/>').replace("</w:rubyBase>", '<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>Plain</w:t></w:r></w:rubyBase>');
  const second = source.slice(start, end).replace(">hint<", ">note<").replace(">Base<", ">Other<");
  parts.set("word/header1.xml", encode(source.slice(0, start) + first + second + source.slice(end)));
  const rtf = await convert(createStoredZipArchive(Object.fromEntries(parts)), "async");
  assert.equal(rtf.split("\\fldinst EQ ").length - 1, 2);
  const runs = inspect(rtf.replaceAll("{\\*\\fldinst ", "{")).filter(item => item.story === "header");
  const text = runs.map(item => item.run.value).join("");
  assert.ok(text.includes("(é漢{}\\),BoldPlain)"), text);
  assert.ok(text.includes("(note),Other)"), text);
  const base = runs.findIndex((_, at) => runs.slice(at, at + 9).map(item => item.run.value).join("") === "BoldPlain");
  assert.ok(base >= 0);
  assert.ok(runs.slice(base, base + 4).every(item => item.run.bold && item.run.highlight === 0xffff00 + 1));
  assert.ok(runs.slice(base + 4, base + 9).every(item => !item.run.bold && !item.run.highlight));
  assert.ok(runs.filter(item => item.run.value === "O").every(item => !item.run.bold));
  assert.ok(text.trimEnd().endsWith(" after"));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps story ruby RTF output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("footer-center"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst EQ ")) {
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
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "input limit" ? error instanceof RangeError : error === failure);
    if (!mode.endsWith("limit")) assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
