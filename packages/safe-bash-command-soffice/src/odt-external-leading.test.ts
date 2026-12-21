import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/odt-external-leading/recorded.json" with {type: "json"};

// Actual LibreOfficeDev 24.8.8.0.0 WASM, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Complete WASM-saved settings;
// each control changes one boolean. Baselines are points from page top.
// 8pt regular and 24pt bold italic use explicit A/B/C lines, without wrapping.
const encode = (value: string) => new TextEncoder().encode(value);
const setting = (name: string, value: string) => `<config:config-item config:name="${name}" config:type="boolean">${value}</config:config-item>`;
for (const sample of recorded) {
  const entries = readZipArchiveEntries(await readFile(new URL(`./fixtures/odt-external-leading/${sample.name}.odt`, import.meta.url)));
  const settings = new TextDecoder().decode(entries.get("settings.xml"));
  assert.ok(settings.includes(setting("AddExternalLeading", "true")));
  assert.ok(settings.includes(setting("UnxForceZeroExtLeading", "false")));
  for (const route of ["command", "sync"] as const)
  for (const mode of ["default", "disabled", "former", "absent"] as const)
  it(`ODT external leading ${sample.name}: ${mode} (${route})`, async () => {
    const changed = mode === "disabled" ? settings.replace(setting("AddExternalLeading", "true"), setting("AddExternalLeading", "false"))
      : mode === "former" ? settings.replace(setting("UseFormerLineSpacing", "false"), setting("UseFormerLineSpacing", "true"))
      : mode === "absent" ? settings.replace(setting("AddExternalLeading", "true"), "") : settings;
    const input = createStoredZipArchive({...Object.fromEntries(entries), "settings.xml": encode(changed)});
    const original = input.slice(), previous = encode("previous PDF");
    const files = new Map([["/input.odt", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(files.get("/input.odt"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(display.images.length, 0); assert.equal(display.paths.length, 0);
      const ys = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
      const baselines = mode === "disabled" ? sample.disabled : sample.baselines;
      assert.equal(ys.length, baselines.length);
      for (const [index, expected] of baselines.entries()) {
        const glyphs = display.glyphs.filter(glyph => glyph.baselineY === ys[index]);
        assert.equal(glyphs.map(glyph => glyph.unicode).join("").trimEnd(), sample.lines[index]);
        assert.ok(Math.abs(page.height - ys[index]! - expected) < 0.001, `line ${index + 1}: ${page.height - ys[index]!} != ${expected}`);
        assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54.1) < 0.001);
      }
      for (const glyph of display.glyphs) {
        assert.equal(glyph.fontSize, sample.size);
        assert.equal(glyph.fontName.split("+").at(-1), sample.font);
        assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      }
    } finally {await fs.destroy();}
  });
}

for (const failure of ["input limit", "output limit", "publication cancellation"] as const)
it(`keeps disabled-leading conversion atomic on ${failure}`, async () => {
  const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/odt-external-leading/Arial-8-regular.odt", import.meta.url)));
  const settings = new TextDecoder().decode(entries.get("settings.xml"));
  entries.set("settings.xml", encode(settings.replace(setting("AddExternalLeading", "true"), setting("AddExternalLeading", "false"))));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice(), previous = encode("previous PDF");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "publication cancellation") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    await assert.rejects(async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "publication cancellation" ? {name: "AbortError"} : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
