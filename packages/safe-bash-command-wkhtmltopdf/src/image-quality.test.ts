import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, PdfMemoryBudget, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

const pixels = new Uint8Array(32 * 32 * 4);
let seed = 1;
for (let i = 0; i < pixels.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  pixels[i] = i % 4 === 3 ? 255 : seed >>> 24;
}
function image(alpha = false) {
  const data = pixels.slice();
  if (alpha) for (let i = 3; i < data.length; i += 4) data[i] = i % 256;
  return `<img src="data:image/png;base64,${Buffer.from(encodePng({ width: 32, height: 32, data })).toString("base64")}">`;
}
async function fixture(args: string[], html: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode(html));
  await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
  const errors: Uint8Array[] = [];
  return {
    context: {
      command: "wkhtmltopdf", env: {}, args: [...args, "input.html", "out.pdf"], fs, cwd: "/",
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } },
    },
    output: () => readFuseFile(fs, "/out.pdf"),
    errors: () => Buffer.concat(errors).toString(),
  };
}

// Recorded with wkhtmltopdf 0.12.6 (patched Qt), --quiet --image-quality Q,
// using the deterministic embedded 32x32 PNG above. Each exits 0, stderr is
// empty, and the one-page PDF's first JPEG luminance quantizer is as below.
for (const [quality, quantizer] of [[0, 255], [20, 40], [50, 16], [94, 2], [100, 1]] as const) {
  test(`image quality ${quality} controls body and table JPEG encoding`, async () => {
    const f = await fixture(["--image-quality", String(quality)], `${image()}<table><tr><td>${image()}</td></tr></table>`);
    const result = await runWkhtmltopdf(f.context);
    assert.equal(result.exitCode, 0, f.errors());
    assert.equal(f.errors(), "");
    const bytes = Buffer.from(await f.output());
    let count = 0;
    for (let at = bytes.indexOf(Buffer.from([255, 219])); at >= 0; at = bytes.indexOf(Buffer.from([255, 219]), at + 2)) {
      assert.equal(bytes[at + 5], quantizer);
      count++;
    }
    assert.equal(count, 2);
    const doc = PdfDocument.load(bytes);
    assert.equal(doc.pageCount, 1);
    assert.equal(doc.getPage(0).evaluateDisplayList().images.length, 2);
  });
}

test("standard invocation keeps lossless PNGs and the command entry point accepts quality", async () => {
  const f = await fixture([], image());
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.errors());
  assert.deepEqual(PdfDocument.load(await f.output()).getPage(0).evaluateDisplayList().images[0]!.decodedRgba, pixels);
  const cli = await fixture(["--image-quality", "100"], "<h1>Hello</h1><p>A compact paragraph.</p>");
  assert.equal((await createWkhtmltopdfCommand().execute(cli.context)).exitCode, 0, cli.errors());
  assert.ok(PdfDocument.load(await cli.output()).getPage(0).extractText().includes("Hello"));
});

test("quality preserves PNG transparency", async () => {
  const f = await fixture(["--image-quality", "50"], image(true));
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0, f.errors());
  const rgba = PdfDocument.load(await f.output()).getPage(0).evaluateDisplayList().images[0]!.decodedRgba!;
  for (let i = 3; i < rgba.length; i += 4) assert.equal(rgba[i], i % 256);
});

for (const args of [["--image-quality", "101"], ["--image-quality", "-1"], ["--image-quality", "50"]]) {
  test(`failed conversion preserves output: ${args.join(" ")}`, async () => {
    const f = await fixture(args, '<img src="data:image/png;base64,AAAA">');
    assert.equal((await runWkhtmltopdf(f.context)).exitCode, 1);
    assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
  });
}

test("quality honors shared memory, output bounds and cancellation without publishing", async () => {
  for (const failure of ["memory", "output", "cancel"] as const) {
    const f = await fixture(["--image-quality", "50"], image());
    const budget = new PdfMemoryBudget(failure === "memory" ? 128 * 1024 : 64 * 1024 * 1024);
    const controller = new AbortController();
    const pending = runWkhtmltopdf({ ...f.context, memoryBudget: budget, signal: controller.signal },
      failure === "output" ? { limits: { maxOutputBytes: 1 } } : {});
    if (failure === "cancel") controller.abort(new Error("cancel quality"));
    if (failure === "output") assert.equal((await pending).exitCode, 1);
    else await assert.rejects(pending);
    assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
    assert.equal(budget.liveBytes, 0);
  }
});

test("JPEG admission and cancellation release the caller budget after input decoding", async t => {
  for (const failure of ["memory", "cancel"] as const) {
    const f = await fixture(["--image-quality", "50"], image());
    const budget = new PdfMemoryBudget(64 * 1024 * 1024);
    const controller = new AbortController();
    const reserve = budget.reserve.bind(budget);
    let admitted = false;
    t.mock.method(budget, "reserve", (bytes: number) => {
      if (bytes === 131072 + 16 * 8192) {
        admitted = true;
        if (failure === "memory") return reserve(budget.maxMemoryBytes);
        queueMicrotask(() => controller.abort(new Error("cancel JPEG")));
      }
      return reserve(bytes);
    });
    await assert.rejects(runWkhtmltopdf({ ...f.context, memoryBudget: budget, signal: controller.signal }),
      failure === "memory" ? { code: "E_LIMIT" } : { message: "cancel JPEG" });
    assert.ok(admitted, "must reach JPEG encoding admission");
    assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
    assert.equal(budget.liveBytes, 0);
  }
});

test("JPEG encoding obeys the local retained limit", async () => {
  const f = await fixture(["--image-quality", "50"], image());
  const result = await runWkhtmltopdf(f.context, { limits: { resources: { maxRetainedBytes: 200000 } } });
  assert.equal(result.exitCode, 1);
  assert.ok(f.errors().includes("Image encoding limit exceeded"), f.errors());
  assert.equal(new TextDecoder().decode(await f.output()), "KEEP");
});
