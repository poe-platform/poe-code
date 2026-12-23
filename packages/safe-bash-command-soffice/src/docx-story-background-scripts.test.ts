import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

async function convert(name: string, route: "command" | "file" | "async" | "sync") {
  const input = await readFile(new URL(`./fixtures/docx-story-background-scripts/${name}.docx`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const files = new Map([["/input.docx", new Uint8Array(input)]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual((route === "sync" || route === "async") ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
    const pdf = PdfDocument.load((route === "sync" || route === "async") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8:
// Arial 12pt keeps the full 13.75pt portion background in both stories,
// even when superscript/subscript glyphs are reduced to 7pt.
for (const route of ["command", "file", "async", "sync"] as const)
for (const context of ["header", "footer"] as const)
for (const script of ["baseline", "superscript", "subscript"] as const)
  if (route === "command" || script === "superscript")
  it(`preserves full ${context} background bounds for ${script} (${route})`, async () => {
    const plain = await convert(`${context}-none-${script}`, route);
    const backgrounds = (page: typeof plain) => page.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 1 && path.fillColor.b === 0);
    assert.equal(backgrounds(plain).length, 0);
    const geometry = (page: typeof plain) => page.glyphs.map(g => ({text: g.unicode, size: g.fontSize, font: g.fontName, color: g.color,
      matrix: g.matrix.map(v => Math.round(v * 1e8) / 1e8), width: g.advanceWidth}));
    for (const kind of ["shading", "highlight"]) {
      const page = await convert(`${context}-${kind}-${script}`, route);
      assert.deepEqual(geometry(page), geometry(plain), `${kind} preserves every glyph and its layout`);
      const paths = backgrounds(page);
      assert.ok(paths.length > 0);
      assert.deepEqual(page.paths.filter(path => !paths.includes(path)), plain.paths, "other painted paths remain unchanged");
      const target = page.glyphs.filter(g => g.color.r === 0.8 && g.color.g === 0 && g.color.b === 0);
      assert.equal(target.map(g => g.unicode).join(""), "HH HH");
      const baseline = (context === "header" ? 47.25 : 741.4) + (script === "superscript" ? -4.75 : script === "subscript" ? 1 : 0);
      for (const glyph of target) {
        assert.equal(glyph.fontSize, script === "baseline" ? 12 : 7);
        assert.ok(Math.abs(792 - glyph.baselineY - baseline) < 0.06);
      }
      const rectangles = paths.map(path => {
        assert.equal(path.segments.length, 1);
        const rect = path.segments[0]!;
        if (rect.kind !== "rect") throw new Error("expected background rectangle");
        const top = 792 - rect.y - rect.height;
        assert.ok(Math.abs(top - (context === "header" ? 36 : 730.2)) < 0.06, `${kind} top ${top}`);
        assert.ok(Math.abs(rect.height - 13.75) < 0.06, `${kind} height ${rect.height}`);
        return rect;
      }).sort((a, b) => a.x - b.x);
      const left = rectangles[0]!.x, right = rectangles.at(-1)!.x + rectangles.at(-1)!.width;
      assert.ok(Math.abs(left + 0.1 - target[0]!.matrix[4]) < 0.001);
      const following = page.glyphs[page.glyphs.indexOf(target.at(-1)!) + 1]!;
      // Plain Arial portions advance on the twip grid; their paint bounds and
      // automatic script advances keep the unrounded glyph width.
      const advance = script === "baseline" ? Math.round((right - left) * 20) / 20 : right - left;
      assert.ok(Math.abs(left + advance + 0.1 - following.matrix[4]) < 0.001, "background ends at the following unshaded run");
      assert.ok(Math.abs(right - left - (script === "baseline" ? 37.992 : 22.0037)) < 0.001, "uses the unrounded script layout width");
      for (let i = 1; i < rectangles.length; i++)
        assert.ok(Math.abs(rectangles[i]!.x - rectangles[i - 1]!.x - rectangles[i - 1]!.width) < 0.001, "spaces keep a continuous background");
      const covered = page.glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > left && g.matrix[4] + g.advanceWidth / 2 < right && g.baselineY > rectangles[0]!.y && g.baselineY < rectangles[0]!.y + rectangles[0]!.height);
      assert.deepEqual(covered, target, "unshaded neighbors stay outside the background");
    }
  });

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps story script backgrounds bounded and atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-background-scripts/header-shading-superscript.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("1 1 0 rg")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("background storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const context = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {...context, filesystem: fs, limits})
      : createSofficeCommand({limits}).execute({...context, fs, command: "soffice", cwd: "/", env: {},
        ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "background paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
