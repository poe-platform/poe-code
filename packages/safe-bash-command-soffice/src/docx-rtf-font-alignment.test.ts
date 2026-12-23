import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-rtf-font-alignment.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
async function inspect(bytes: Uint8Array) {
  let state = {size: 24, alignment: null as string | null}, body = false;
  const stack: typeof state[] = [], paragraphs: {text: string; alignment: string | null; sizes: number[]}[] = [];
  let paragraph = {text: "", alignment: null as string | null, sizes: [] as number[]};
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push({...state});
    if (token.kind === "close") state = stack.pop()!;
    if (token.kind === "byte" && body && token.byte >= 32) {
      paragraph.text += String.fromCharCode(token.byte);
      paragraph.sizes.push(state.size / 2);
    }
    if (token.kind !== "control") continue;
    assert.ok(token.name !== "up" && token.name !== "dn", "paragraph alignment must not shift individual runs");
    if (token.name === "pard") {body = true; state.alignment = null;}
    if (token.name === "plain") state.size = 24;
    if (token.name === "fs") state.size = token.parameter!;
    if (["fahang", "facenter", "favar", "faroman", "faauto"].includes(token.name)) state.alignment = token.name;
    if (token.name === "par") {
      paragraph.alignment = state.alignment;
      paragraphs.push(paragraph);
      paragraph = {text: "", alignment: null, sizes: []};
    }
  }
  return paragraphs;
}
async function convert(input: Uint8Array, route: "async" | "file" | "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "rtf:Rich Text Format", "--outdir", "/", "/input.docx"];
  if (route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get("/input.rtf")!;
  }
  const fs = createMemoryFuseFileSystem();
  const scratch = new Set<Parameters<typeof fs.release>[1]>();
  let chunks = 0;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) {
      return fs.publish!(parent, name, (async function* () {for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.rtf", encode("previous"));
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, ...io})
      : await createSofficeCommand().execute({fs: filesystem, cwd: "/", env: {}, command: "soffice", ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.ok(chunks);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
    return await readFuseFile(fs, "/input.rtf");
  } finally {await fs.destroy();}
}
function fixture(variant: string) {
  return new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-text-alignment/${variant}.docx`, import.meta.url)));
}
it("matches recorded WASM DOCX-to-RTF font alignment without changing text or run sizes", async () => {
  let plain: string | undefined;
  for (const entry of recorded.cases) {
    const input = fixture(entry.variant);
    assert.equal(createHash("sha256").update(input).digest("hex"), entry.inputSHA256);
    const bytes = await convert(input, "async"), paragraphs = await inspect(bytes);
    assert.deepEqual(paragraphs.map(p => p.alignment), entry.fontAlignments, entry.variant);
    assert.deepEqual(paragraphs.map(p => p.text), ["Small LARGE tail.", "Second paragraph."]);
    assert.deepEqual(paragraphs[0]!.sizes, entry.variant === "uniform-top" ? Array(17).fill(11) : [
      ...Array(6).fill(11), ...Array(5).fill(30), ...Array(6).fill(11)
    ]);
    assert.deepEqual(paragraphs[1]!.sizes, Array(17).fill(11));
    const rtf = decode(bytes);
    if (entry.variant === "plain") plain = rtf;
    else if (entry.variant !== "uniform-top")
      assert.equal(rtf.replace("\\" + entry.fontAlignments[0], ""), plain, "only the paragraph alignment changes");
  }
});
for (const route of ["file", "command"] as const) it(`retains font alignment through ${route} with bounded publication and cleanup`, async () => {
  assert.deepEqual((await inspect(await convert(fixture("top"), route))).map(p => p.alignment), ["fahang", null]);
});

it("resolves document defaults, paragraph style inheritance, direct overrides and explicit resets", async () => {
  const alignment = (value: string) => `<w:textAlignment w:val="${value}"/>`;
  const paragraph = (label: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const style = (name: string, properties: string, parent = "") => `<w:style w:type="paragraph" w:styleId="${name}"${name === "Normal" ? ' w:default="1"' : ""}>${parent ? `<w:basedOn w:val="${parent}"/>` : ""}<w:pPr>${properties}</w:pPr></w:style>`;
  const use = (name: string) => `<w:pStyle w:val="${name}"/>`;
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:pPrDefault><w:pPr>${alignment("bottom")}</w:pPr></w:pPrDefault></w:docDefaults>${style("Normal", alignment("top"))}${style("Child", "", "Normal")}${style("Auto", alignment("auto"), "Child")}${style("Base", alignment("baseline"), "Child")}${style("Document", "")}</w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body>${paragraph("Default style")}${paragraph("Inherited", use("Child"))}${paragraph("Center", use("Child") + alignment("center"))}${paragraph("Auto", use("Child") + alignment("auto"))}${paragraph("Baseline", use("Child") + alignment("baseline"))}${paragraph("Style auto", use("Auto"))}${paragraph("Style baseline", use("Base"))}${paragraph("Document defaults", use("Document"))}${paragraph("Heading", use("Child") + '<w:outlineLvl w:val="0"/>')}${paragraph("Next default")}</w:body></w:document>`)
  });
  const output = await inspect(await convert(input, "async"));
  assert.deepEqual(output.map(p => p.alignment), ["fahang", "fahang", "facenter", "faauto", "faroman", "faauto", "faroman", "favar", "fahang", "fahang"]);
  assert.deepEqual(output.map(p => p.text), ["Default style", "Inherited", "Center", "Auto", "Baseline", "Style auto", "Style baseline", "Document defaults", "Heading", "Next default"]);
});
it("keeps synchronous RTF conversion explicitly unsupported without altering files", () => {
  const input = fixture("top"), sentinel = encode("previous"), files = new Map([["/input.docx", input], ["/input.rtf", sentinel]]);
  const result = runSofficeCliSync(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.rtf", sentinel]]));
});
for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`preserves aligned input and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("top"), sentinel = encode("previous"), scratch = new Set<Parameters<typeof fs.release>[1]>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", sentinel);
    const conversion = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 10} : failure === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "output limit") assert.equal((await conversion).exitCode, 1);
    else await assert.rejects(conversion, error => failure === "cancel publication" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), sentinel);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
