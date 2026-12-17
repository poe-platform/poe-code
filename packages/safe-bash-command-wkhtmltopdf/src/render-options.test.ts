import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function convert(args: string[], input: string | Uint8Array, cli = false) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("existing PDF");
  await writeFuseFile(fs, "/out.pdf", original);
  const diagnostics: Uint8Array[] = [];
  const output: Uint8Array[] = [];
  const context = {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal: new AbortController().signal,
    args: [...args, "-", "/out.pdf"], stdin: toByteSource(input),
    stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes); } },
  };
  const result = cli ? await createWkhtmltopdfCommand().execute(context) : await runWkhtmltopdf(context);
  assert.equal(output.length, 0);
  return { ...result, bytes: await readFuseFile(fs, "/out.pdf"), original, stderr: Buffer.concat(diagnostics).toString() };
}

for (const args of [
  ["--zoom", "2"], ["--zoom", "1"], ["--minimum-font-size", "24"],
  ["--disable-smart-shrinking"], ["--enable-smart-shrinking"],
  ["--viewport-size", "800x600"], ["--print-media-type"], ["--no-print-media-type"],
  ["--image-quality", "50"], ["--image-quality", "94"], ["--image-dpi", "72"],
  ["--no-pdf-compression"], ["--enable-forms"],
]) {
  test(`unsupported renderer request ${args.join(" ")} fails without publishing`, async () => {
    const result = await convert(args, "<p>Report</p>");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("UNSUPPORTED_CAPABILITY"), result.stderr);
    assert.ok(result.stderr.includes(args[0]!), result.stderr);
    assert.deepEqual(result.bytes, result.original);
  });
}

test("the command entry point rejects unsupported renderer flags", async () => {
  const result = await convert(["--enable-forms"], '<input name="answer" value="42">', true);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.bytes, result.original);
});

test("encoding decodes main-input bytes and preserves the UTF-8 neighbor", async () => {
  for (const [args, bytes] of [
    [["--encoding", "windows-1252"], Buffer.from("<p>caf\xe9</p>", "latin1")],
    [["--encoding", "UTF-8"], new TextEncoder().encode("<p>café</p>")],
    [[], new TextEncoder().encode("<p>café</p>")],
  ] as const) {
    const result = await convert([...args], bytes);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(PdfDocument.load(result.bytes).getPage(0).extractText().trim(), "café");
  }
});

test("an unknown encoding fails before replacing the output", async () => {
  const result = await convert(["--encoding", "not-an-encoding"], "<p>Report</p>");
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("--encoding"), result.stderr);
  assert.deepEqual(result.bytes, result.original);
});

test("no-images skips body and table PNGs while images re-enables them", async () => {
  const png = encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) });
  const image = `<img src="data:image/png;base64,${Buffer.from(png).toString("base64")}">`;
  const html = `<p>Before</p>${image}<table><tr><td>Cell${image}</td></tr></table><p>After</p>`;
  for (const [args, count] of [[[], 2], [["--no-images"], 0], [["--no-images", "--images"], 2]] as const) {
    const result = await convert([...args], html);
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.bytes).getPage(0);
    assert.equal(page.evaluateDisplayList().images.length, count);
    for (const text of ["Before", "Cell", "After"]) assert.ok(page.extractText().includes(text));
  }
});

test("no-images does not decode malformed images in body or table content", async () => {
  const result = await convert(["--no-images"], '<img src="data:image/png;base64,AAAA"><table><tr><td>Cell<img src="data:image/png;base64,AAAA"></td></tr></table>');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(result.bytes).getPage(0).evaluateDisplayList().images.length, 0);
});

test("supported page size and disabled forms still produce a PDF", async () => {
  const result = await convert(["--page-size", "Letter", "--disable-forms"], "<p>Report</p>", true);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(result.bytes).getPage(0);
  assert.equal(page.width, 612);
  assert.equal(page.height, 792);
  assert.ok(page.extractText().includes("Report"));
});

test("encoding and images use each object's settings without leaking into the next page", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/latin.html", Buffer.from("<p>caf\xe9</p><table><tr><td><img src=\"data:image/png;base64,AAAA\"></td></tr></table>", "latin1"));
  await writeFuseFile(fs, "/utf8.html", new TextEncoder().encode("<p>café UTF-8</p>"));
  const result = await runWkhtmltopdf({
    args: ["/latin.html", "--encoding", "windows-1252", "--no-images", "/utf8.html", "/out.pdf"],
    fs, cwd: "/", signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  const doc = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
  assert.equal(doc.pageCount, 2);
  assert.equal(doc.getPage(0).extractText().trim(), "café");
  assert.equal(doc.getPage(1).extractText().trim(), "café UTF-8");
});

test("renderer rejection publishes no stdout bytes", async () => {
  const result = await runWkhtmltopdf({
    args: ["--no-pdf-compression", "-", "-"], fs: createMemoryFuseFileSystem(), cwd: "/",
    signal: new AbortController().signal, stdin: toByteSource("<p>Report</p>"),
    stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 1);
});

test("trusted renderers still receive parsed settings outside the built-in profile", async () => {
  let opened = false;
  const result = await runWkhtmltopdf({
    args: ["--zoom", "2", "--enable-forms", "-", "-"], fs: createMemoryFuseFileSystem(), cwd: "/",
    signal: new AbortController().signal, stdin: toByteSource("<p>Report</p>"),
    stdout: { async write() {} }, stderr: { async write() {} },
  }, {
    renderer: {
      profile: { id: "trusted", features: [] },
      async open({ job }) {
        opened = true;
        assert.equal(job.objects[0]!.settings.load.zoomFactor, 2);
        assert.equal(job.objects[0]!.settings.produceForms, true);
        return { success: true, errorCode: 0, chunks: [new TextEncoder().encode("%PDF-test")], async close() {} };
      },
    },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(opened);
});
