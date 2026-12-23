import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";
import reference from "./fixtures/docx-implicit-kerning/reference.json" with {type: "json"};

function characters(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>();
  const colors = new Map<number, number>(), fonts = new Map<number, string>();
  const result = [];
  let story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "font-write") fonts.set(event.index, event.name);
    else if (event.kind === "font-exists") value = fonts.has(event.index) ? 1 : 0;
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") for (const char of event.value) if (char.trim()) {
      result.push({story, char, font: fonts.get(event.font), size: event.size, color: event.color,
        kerning: event.autoKerning, bold: event.bold, italic: event.italic});
    }
    step = parser.next(value);
  }
  assert.ok(result.length);
  return result;
}

for (const sample of reference.cases) it(`matches recorded WASM implicit kerning: ${sample.input}`, async () => {
  const input = await readFile(new URL(`./fixtures/docx-implicit-kerning/${sample.input}`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const expected = await readFile(new URL(`./fixtures/docx-implicit-kerning/${sample.input.slice(0, -5)}.rtf`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(characters(await readFuseFile(fs, "/input.rtf")), characters(expected));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
  } finally {await fs.destroy();}
});

for (const route of ["file", "map"] as const) it(`preserves implicit kerning through the async ${route} API`, async () => {
  const input = await readFile(new URL("./fixtures/docx-implicit-kerning/header-empty-styles-kernNone.docx", import.meta.url));
  const expected = await readFile(new URL("./fixtures/docx-implicit-kerning/header-empty-styles-kernNone.rtf", import.meta.url));
  const args = ["--convert-to", "rtf", "/input.docx"];
  if (route === "map") {
    const files = new Map([["/input.docx", new Uint8Array(input)]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(characters(files.get("/input.rtf")!), characters(expected));
    assert.deepEqual(files.get("/input.docx"), new Uint8Array(input));
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(characters(await readFuseFile(fs, "/input.rtf")), characters(expected));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
    } finally {await fs.destroy();}
  }
});

for (const failure of ["none", "storage", "cancellation", "output limit"] as const)
it(`bounds implicit RTF kerning IO and cleans up after ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-implicit-kerning/header-empty-styles-kernNone.docx", import.meta.url)));
  const previous = new TextEncoder().encode("existing RTF"), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let writes = 0, opened = 0, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (++writes === 8 && failure === "storage") throw new Error("kerning storage failed");
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "cancellation") controller.abort(); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.rtf", previous);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure === "cancellation") await assert.rejects(pending, {name: "AbortError"});
    else assert.equal((await pending).exitCode, failure === "none" ? 0 : 1, diagnostic);
    if (failure === "storage") assert.ok(diagnostic.includes("kerning storage failed"), diagnostic);
    if (failure !== "none") assert.deepEqual(await readFuseFile(backing, "/input.rtf"), previous);
    assert.ok(writes && opened);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
