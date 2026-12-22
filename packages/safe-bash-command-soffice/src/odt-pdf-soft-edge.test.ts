import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import reference from "./fixtures/odt-pdf-soft-edge/reference.json" with {type: "json"};

for (const format of ["png", "jpeg"]) it(`fades ODT ${format} picture alpha inward without moving text or changing colors`, async () => {
  let baseline: ReturnType<ReturnType<typeof PdfDocument.load>["getPage"]> | undefined;
  for (const expected of reference.cases.filter(item => item.file.startsWith(format))) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-pdf-soft-edge/${expected.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSha256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        signal: new AbortController().signal, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0);
      assert.equal(pdf.pageCount, 1);
      baseline ??= page;
      const display = page.evaluateDisplayList(), plain = baseline.evaluateDisplayList(), image = display.images.at(-1)!;
      assert.deepEqual(display.glyphs, plain.glyphs, "picture effects must not reflow text");
      assert.deepEqual(image.matrix, plain.images[0]!.matrix, "soft edges keep picture bounds");
      assert.deepEqual([image.width, image.height], [expected.width, expected.height], expected.file);
      const combined = expected.file.includes("combined");
      assert.equal(display.images.length, combined ? 2 : 1, "glow paints before the softened picture");
      if (combined) {
        const halo = display.images[0]!;
        assert.deepEqual(halo.matrix.slice(0, 4), [80, 0, 0, 44]);
        assert.deepEqual(halo.matrix.slice(4), [image.matrix[4] - 4, image.matrix[5] - 4]);
      }
      if (!expected.profiles.length) {
        assert.deepEqual(image.decodedRgba, plain.images[0]!.decodedRgba, "zero radius is exact");
        continue;
      }
      const pixels = page.renderToBitmap({dpi: 72, hideText: true, cropRect: {x: 105, y: 50, width: 6, height: 1}}).data;
      for (const [i, value] of expected.edgePixels!.entries())
        assert.ok(Math.abs(pixels[i]! - value) <= 6, `${expected.file} rendered edge ${i}: ${pixels[i]} vs ${value}`);
      const sample = (x: number, y: number) => [...image.decodedRgba!.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
      for (const [edge, profile] of expected.profiles.entries()) for (const [offset, alpha] of profile.entries()) {
        const [x, y] = [[offset, 50], [image.width - 1 - offset, 50], [50, offset], [50, image.height - 1 - offset]][edge]!;
        const actual = sample(x!, y!)[3]!;
        assert.ok(Math.abs(actual - alpha) <= 5, `${expected.file} edge ${edge} sample ${offset}: ${actual} vs ${alpha}`);
      }
      for (const [i, [x, y]] of [[50, 40], [250, 40], [50, 110], [250, 110]].entries()) {
        const actual = sample(x!, y!);
        for (const [channel, value] of expected.interior[i]!.entries())
          assert.ok(Math.abs(actual[channel]! - value) <= 2, `${expected.file} interior ${i} channel ${channel}`);
      }
    } finally {await fs.destroy();}
  }
});

it("renders soft edges through the synchronous SDK", async () => {
  const {runSofficeCliSync} = await import("./index.js");
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-pdf-soft-edge/png-soft2.odt", import.meta.url)));
  const files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const image = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images.at(-1)!;
  assert.deepEqual([image.width, image.height], [300, 150]);
  assert.ok(image.decodedRgba![(50 * image.width) * 4 + 3]! < 10);
  assert.equal(image.decodedRgba![(50 * image.width + 40) * 4 + 3], 255);
});

for (const failure of ["budget", "cancel"] as const) it(`keeps soft-edge PDF publication atomic on ${failure}`, async () => {
  const {runSofficeFileCli} = await import("./index.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel soft edge");
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-pdf-soft-edge/png-soft2.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && failure === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(reason); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "budget" ? error instanceof RangeError : error === reason);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});
