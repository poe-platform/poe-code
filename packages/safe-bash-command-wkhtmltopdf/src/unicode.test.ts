import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, dictSet } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { pdfAstRenderer } from "./pdf-renderer.js";
import { createWkhtmltopdfCommand, runWkhtmltopdf, type WkhtmltopdfCommandOptions } from "./command.js";

async function convert(html: string, args: string[] = [], cli = false, options: WkhtmltopdfCommandOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(html.startsWith("<!doctype") ? html : `<!doctype html><html><head><meta charset="UTF-8"></head><body>${html}</body></html>`);
  const original = new TextEncoder().encode("existing destination");
  await writeFuseFile(fs, "/input.html", input);
  await writeFuseFile(fs, "/output.pdf", original);
  const stdout: Uint8Array[] = [], stderr: string[] = [];
  const context = {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal,
    args: [...args, "/input.html", "/output.pdf"], stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(new TextDecoder().decode(bytes)); } },
  };
  const result = cli ? await createWkhtmltopdfCommand(options).execute(context) : await runWkhtmltopdf(context, options);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  const output = await readFuseFile(fs, "/output.pdf");
  if (result.exitCode !== 0) assert.deepEqual(output, original);
  assert.deepEqual(stdout, []);
  return { result, output, diagnostic: stderr.join("") };
}

for (const cli of [false, true]) {
  for (const text of ["Report: Lodz 2026?", "Résumé: café, ŠŒŽ šœžŸ € — •."]) {
    test(`supported text stays selectable (cli=${cli}): ${text}`, async () => {
      const { result, output, diagnostic } = await convert(`<p>${text}</p>`, [], cli);
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(PdfDocument.load(output).getPage(0).extractText().trim(), text);
    });
  }
  for (const [text, code] of [
    ["Résumé: Łódź, İstanbul.", "U+0141"],
    ["Отчёт: Привет мир.", "U+041E"],
    ["Report: 世界 東京.", "U+4E16"],
    ["emoji 🙂", "U+1F642"],
    ["decomposed e\u0301", "U+0301"],
    ["invalid entity &#x110000;", "U+FFFD"],
  ]) {
    test(`unsupported text rejects without publishing (cli=${cli}): ${text}`, async () => {
      const { result, diagnostic } = await convert(`<p>${text}</p>`, [], cli);
      assert.equal(result.exitCode, 1);
      assert.ok(diagnostic.includes("UNSUPPORTED_CAPABILITY"), diagnostic);
      assert.ok(diagnostic.includes(code!), diagnostic);
      assert.ok(diagnostic.includes("--font-file"), diagnostic);
    });
  }
}

for (const html of [
  "<h1>Ł</h1>", "<pre>Ł</pre>", "<blockquote>Ł</blockquote>",
  "<ul><li>Ł</li></ul>", "<dl><dt>Name</dt><dd>Ł</dd></dl>",
  "<table><tr><td>Ł</td></tr></table>", "<svg><text>Ł</text></svg>",
  "<p>&#321;</p>",
]) {
  test(`checks glyph coverage in ${html}`, async () => {
    const { result, diagnostic } = await convert(html);
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("U+0141"), diagnostic);
  });
}

for (const args of [
  ["--header-left", "Ł"], ["--header-center", "Ł"], ["--header-right", "Ł"],
  ["--footer-left", "Ł"], ["--footer-center", "Ł"], ["--footer-right", "Ł"],
  ["--title", "Ł", "--header-left", "[doctitle]"],
  ["--replace", "name", "Ł", "--footer-right", "[name]"],
  ["--replace", "body", "Ł"],
]) {
  test(`checks substituted text: ${args.join(" ")}`, async () => {
    const { result, diagnostic } = await convert("<p>body</p>", args);
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("U+0141"), diagnostic);
  });
}

test("non-rendered Unicode does not require a display font", async () => {
  const { result, output, diagnostic } = await convert('<!doctype html><html><head><title>世界</title></head><body><!-- Ł --><script>"Отчёт"</script><p>Report</p></body></html>');
  assert.equal(result.exitCode, 0, diagnostic);
  assert.equal(PdfDocument.load(output).getPage(0).extractText().trim(), "Report");
});

for (const limits of [{ resources: { maxInputBytes: 16 } }, { resources: { maxWork: 1 } }, { resources: { maxDecodedBytes: 16 } }, { resources: { maxRetainedBytes: 16 } }, { maxOutputBytes: 16 }]) {
  test(`Unicode conversion retains resource limits: ${JSON.stringify(limits)}`, async () => {
    const { result, diagnostic } = await convert("<p>Résumé ŠŒŽ</p>", [], false, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("LIMIT_EXCEEDED"), diagnostic);
  });
}

// Abort after layout has created the page, while a long header is being checked.
test("font validation yields and cancellation preserves input and destination", async t => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original bytes");
  const input = new TextEncoder().encode("<p>Résumé</p>");
  await writeFuseFile(fs, "/input.html", input);
  await writeFuseFile(fs, "/output.pdf", original);
  const controller = new AbortController();
  const reason = new Error("cancel font validation");
  const doc = PdfDocument.create();
  const addPage = doc.addPage.bind(doc);
  t.mock.method(PdfDocument, "create", () => doc);
  t.mock.method(doc, "addPage", (...args: Parameters<typeof addPage>) => {
    setTimeout(() => controller.abort(reason), 0);
    return addPage(...args);
  });
  await assert.rejects(runWkhtmltopdf({
    fs, cwd: "/", signal: controller.signal,
    args: ["--header-left", "Š".repeat(1024 * 512), "/input.html", "/output.pdf"],
    stdin: toByteSource(""), stdout: { async write() { assert.fail("no PDF may be published"); } },
    stderr: { async write() { assert.fail("cancellation must propagate"); } },
  }), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/output.pdf"), original);
});

test("unsupported characters never emit partial PDF bytes to stdout", async () => {
  const result = await runWkhtmltopdf({
    fs: createMemoryFuseFileSystem(), cwd: "/", signal: new AbortController().signal,
    args: ["-", "-"], stdin: toByteSource("<p>ASCII first</p><p>世界</p>"),
    stdout: { async write() { assert.fail("no partial PDF"); } }, stderr: { async write() {} },
  });
  assert.deepEqual(result, { kind: "rejected", exitCode: 1, code: "UNSUPPORTED_CAPABILITY" });
});

test("trusted renderer overrides preserve supported CJK fonts and text", async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage();
  const font = cosDict({
    Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName("STSong-Light"),
    Encoding: cosName("UniGB-UCS2-H"),
    DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType0"), BaseFont: cosName("STSong-Light") })]),
  });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: font }) }));
  page.setRawContentStream("BT /F 12 Tf 20 180 Td <4e16754c> Tj ET");
  const pdf = doc.save();
  for (const cli of [false, true]) {
    const { result, output, diagnostic } = await convert("<p>世界</p>", [], cli, {
      renderer: { profile: pdfAstRenderer.profile, async open() {
        return { success: true, errorCode: 0, chunks: [pdf], async close() {} };
      } },
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(output, pdf);
    assert.equal(PdfDocument.load(output).getPage(0).extractText().trim(), "世界");
  }
});
