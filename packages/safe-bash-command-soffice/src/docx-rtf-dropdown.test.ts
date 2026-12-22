import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-dropdown/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}.docx`, import.meta.url)));
function text(rtf: string) {
  const bytes = encode(rtf), parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  let step = parser.next(), result = "";
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") result += event.value;
    step = parser.next(value);
  }
  return result;
}
function groups(rtf: string, destination = "field") {
  const marker = destination === "field" ? "{\\field" : `{\\*\\${destination} `, result: string[] = [];
  let start = rtf.indexOf(marker);
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0);
    result.push(rtf.slice(start, end));
    start = rtf.indexOf(marker, end);
  }
  return result;
}
function dropdowns(rtf: string) {
  return groups(rtf).map(field => {
    assert.ok(field.includes("FORMDROPDOWN"));
    assert.ok(field.includes("\\fftype2\\ffhaslistbox1"));
    return {selected: Number.parseInt(field.split("\\ffres")[1] ?? "0", 10),
      entries: groups(field, "ffl").map(entry => text(`{\\rtf1\\ansi\\uc1 ${entry.slice("{\\*\\ffl ".length, -1)}}`))};
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "bytes") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input.slice()]]), original = input.slice();
  const args = ["--headless", "--convert-to", "rtf", "/source.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/source.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    return decode(route === "bytes" ? files.get("/source.rtf") : await readFuseFile(fs, "/source.rtf"));
  } finally {await fs.destroy();}
}

// Recorded Matbee LibreOffice 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Exact field groups independently reread to DOCX ddList with these choices/index;
// PDF rereads display Sam/Taylor. Editing only the restored result 1 -> 2 renders
// Taylor. Names/help/status are lost; modern controls remain static. No live oracle.
for (const reference of references) it(`matches recorded RTF and reread dropdown data: ${reference.name}`, async () => {
  const input = fixture(reference.fixture);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const rtf = await convert(input);
  assert.deepEqual(groups(rtf), reference.rtfFields);
  assert.deepEqual(dropdowns(rtf), reference.rereadFields);
  assert.equal(text(rtf).split("\n").join(""), reference.text);
});
for (const route of ["command", "file"] as const) it(`retains the editable dropdown through ${route}`, async () => {
  const reference = references[0]!;
  assert.deepEqual(groups(await convert(fixture(reference.fixture), route)), reference.rtfFields);
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
function field(entries: string[], selected = 0, instruction = "FORMDROPDOWN") {
  return `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:ddList><w:result w:val="${selected}"/>${entries.map(label => `<w:listEntry w:val="${escapeXml(label)}"/>`).join("")}</w:ddList></w:ffData></w:fldChar></w:r><w:r><w:instrText>${escapeXml(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escapeXml(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("STALE")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}
it("streams escaped choices and preserves adjacent, empty and table dropdowns", async t => {
  const label = '🚀 R&D {draft} \\ "quoted"\n\t'.repeat(1000), entries = ["", label, label];
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const rtf = await convert(document(`<w:p>${field(entries, 2, " formdropdown ".padEnd(256))}${field([])}${run(" After")}${field(["Last"])}</w:p><w:tbl><w:tr><w:tc><w:p>${run("Cell ")}${field(["Table"])}</w:p></w:tc></w:tr></w:tbl><w:p>${field(["Only"])}</w:p>`));
  assert.deepEqual(dropdowns(rtf), [{selected: 2, entries}, {selected: 0, entries: []}, {selected: 0, entries: ["Last"]}, {selected: 0, entries: ["Table"]}, {selected: 0, entries: ["Only"]}]);
  assert.ok(text(rtf).includes(" After"));
  assert.ok(text(rtf).includes("Cell "));
  assert.ok(!rtf.includes("STALE"));
});
it("keeps unknown and oversized instructions as cached text", async () => {
  const rtf = await convert(document(`<w:p>${["UNKNOWN", "FORMDROPDOWN extra", "FORMDROPDOWN".padEnd(257)].map(instruction => field(["Choice"], 0, instruction)).join("")}${run(" FORMDROPDOWN")}</w:p>`));
  assert.deepEqual(groups(rtf), []);
  assert.equal(text(rtf), "STALESTALESTALE FORMDROPDOWN\n");
});
it("emits only an in-range selection and defaults to the first choice", async () => {
  const rtf = await convert(document(`<w:p>${field(["First", "Last"], 99)}${field(["First", "Last"], 0)}</w:p>`));
  assert.ok(!rtf.includes("\\ffres99"));
  assert.deepEqual(dropdowns(rtf), [{selected: 0, entries: ["First", "Last"]}, {selected: 0, entries: ["First", "Last"]}]);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps dropdown export atomic and releases scratch storage: ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture(references[0]!.fixture), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const baseline = await convert(input);
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("\\ffl ")) {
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: encode(baseline).length - 1}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
