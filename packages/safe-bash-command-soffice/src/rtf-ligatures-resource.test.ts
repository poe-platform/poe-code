import assert from "node:assert/strict";
import {it} from "node:test";
import fontkit from "@pdf-lib/fontkit";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {RetainedRtfText} from "./retained-rtf.js";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const document = (body: string) => encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\paperw31680\paperh15840\margl1440\margr1440\f0\fs2 ${body}}`);

it("keeps RTF Latin shaping windows and IO bounded with mixed tracking", async t => {
  const create = fontkit.create;
  let largest = 0;
  t.mock.method(fontkit, "create", (...args: Parameters<typeof create>) => {
    const font = create(...args), layout = font.layout;
    t.mock.method(font, "layout", (...args: Parameters<typeof layout>) => {
      largest = Math.max(largest, encode(args[0]).length);
      assert.ok(encode(args[0]).length <= 16384);
      return layout.apply(font, args);
    });
    return font;
  });
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const input = document("office ".repeat(600) + String.raw`\expndtw20 office\expnd0 ` + "office ".repeat(340).trimEnd());
  assert.ok(input.length > 4096);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/long.rtf", input);
    for (const sync of [false, true]) {
      const files = new Map([["/long.rtf", input]]), args = ["--headless", "--convert-to", "pdf", "/long.rtf"];
      const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(sync ? files.get("/long.pdf")! : await readFuseFile(fs, "/long.pdf"));
      let text = "", clusters = 0;
      for (let page = 0; page < pdf.pageCount; page++) for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs) {
        text += glyph.unicode; clusters += Number(glyph.unicode === "ffi");
      }
      assert.equal(text.replaceAll(" ", ""), "office".repeat(941));
      assert.equal(clusters, 940);
      assert.deepEqual(files.get("/long.rtf"), input);
    }
    assert.deepEqual(await readFuseFile(fs, "/long.rtf"), input);
    assert.ok(largest >= 4096);
  } finally {await fs.destroy();}
});

it("restores tracking flags after group state spills and plain resets", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const source = document(`office${"{".repeat(260)}\\expndtw-1 office{\\expnd0 office}\\plain office${"}".repeat(260)}office`);
    const position = await storage.append(source), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, source.length, true), runs = [];
    for await (const style of text.styles(snapshot, 0, true)) runs.push(style.rtfNoLigatures);
    assert.deepEqual(runs, [false, true, false, false, false]);
    assert.deepEqual(new Uint8Array(await storage.read(position, source.length)), source);
  } finally {await storage.close(); await fs.destroy();}
});

for (const failure of ["none", "limit", "cancel"] as const)
it(`keeps RTF ligature output atomic on ${failure}`, async () => {
  const input = document("office fluff"), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    if (failure === "cancel") fs.publish = async (...args) => {controller.abort(); return publish(...args);};
    const run = async () => createSofficeCommand({limits: failure === "limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "none") assert.equal((await run()).exitCode, 0);
    else await assert.rejects(run, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
