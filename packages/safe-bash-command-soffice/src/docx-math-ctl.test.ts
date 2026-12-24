import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-math-ctl/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2 (b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
// Arabic controls have no neutral spaces; Latin controls retain unused szCs=24.
for (const name of Object.keys(reference) as (keyof typeof reference)[])
for (const route of ["command", "file", "async", "sync"] as const)
test(`inline equation uses resolved surrounding font metrics: ${name}, ${route}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-math-ctl/${name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const {glyphs, paths, images} = pdf.getPage(0).evaluateDisplayList();
    const digits = glyphs.filter(g => "12345".includes(g.unicode));
    assert.equal(digits.map(g => g.unicode).join(""), "12345");
    assert.ok(digits.every(g => g.fontSize === 12 && g.fontName === "LiberationSerif" && g.outline));
    assert.equal(images.length, 0); assert.equal(paths.length, 0);
    const prose = glyphs.filter(g => g.unicode.trim() && !digits.includes(g));
    for (const glyph of prose) assert.ok(Math.abs(792 - glyph.baselineY - reference[name].textY) < 0.002, "prose baseline is unchanged");
    digits.forEach((g, i) => {
      const [x, y] = reference[name].digits[i]!;
      // Native RTL controls differ by at most one device pixel plus a twip.
      assert.ok(Math.abs(g.matrix[4] - x!) < (name.includes("latin") ? 0.8 : 0.15), "horizontal equation placement is unchanged");
      const displacement = prose[0]!.baselineY - g.baselineY;
      // One twip plus the equation's independently rounded internal origin.
      assert.ok(Math.abs(displacement - (y! - reference[name].textY)) < 0.06,
        `${name} ${route}: equation displacement ${displacement}, WASM ${y! - reference[name].textY}`);
    });
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const failure of ["output limit", "cancel publication"] as const)
test(`complex-script equation preserves source and published output on ${failure}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-math-ctl/rtl-cs24.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    const controller = new AbortController(), cancelled = new Error("cancel equation publication");
    const publish = fs.publish!.bind(fs);
    if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => {
      const source = (async function* () { for await (const bytes of chunks) { controller.abort(cancelled); yield bytes; } })();
      return publish(parent, name, source, options);
    };
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await fs.destroy(); }
});
