import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function paths(shape: string, zoom: number, sdk: boolean) {
  const fs = createMemoryFuseFileSystem();
  const output: Uint8Array[] = [], diagnostics: Uint8Array[] = [];
  const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  try {
    const context = {
      command: "wkhtmltopdf", env: {}, fs, cwd: "/", memoryBudget,
      signal: new AbortController().signal,
      args: ["--quiet", "--disable-smart-shrinking", "--zoom", String(zoom), "-", "-"],
      stdin: toByteSource(`<svg width="160" height="80">${shape}</svg>`),
      stdout: { async write(bytes: Uint8Array) { output.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes.slice()); } },
    };
    const result = sdk ? await runWkhtmltopdf(context) : await createWkhtmltopdfCommand().execute(context);
    assert.equal(result.exitCode, 0, Buffer.concat(diagnostics).toString());
    assert.equal(Buffer.concat(diagnostics).length, 0);
    const doc = PdfDocument.load(Buffer.concat(output));
    assert.equal(doc.pageCount, 1);
    return doc.getPage(0).evaluateDisplayList().paths;
  } finally {
    await fs.destroy();
    assert.equal(memoryBudget.liveBytes, 0);
  }
}

// SVG disables rectangle rendering when either used dimension is zero,
// including the default size when width or height is omitted.
const invisibleSizes = [
  'width="0" height="20"',
  'width="40" height="0"',
  'height="20"',
  'width="40"',
  "",
];

for (const sdk of [false, true]) {
  for (const size of invisibleSizes) {
    test(`SVG rectangle with zero or omitted size ${size} is unpainted (sdk=${sdk})`, async () => {
      for (const zoom of [1, 1.5]) {
        assert.deepEqual(await paths(`<rect x="10" y="10" ${size}/>`, zoom, sdk), []);
      }
    });
  }

  test(`empty SVG is unpainted (sdk=${sdk})`, async () => {
    assert.deepEqual(await paths("", 1, sdk), []);
  });

  test(`invisible SVG rectangles preserve positive siblings and zoom (sdk=${sdk})`, async () => {
    const positive = '<rect x="10" y="10" width="40" height="20"/>';
    const invisible = invisibleSizes.map(size => `<rect ${size}/>`).join("");
    const normal = await paths(positive, 1, sdk);
    const zoomed = await paths(positive, 1.5, sdk);
    assert.equal(normal.length, 1);
    assert.equal(zoomed.length, 1);
    assert.deepEqual(await paths(invisible + positive + invisible, 1, sdk), normal);
    assert.deepEqual(await paths(invisible + positive + invisible, 1.5, sdk), zoomed);
    const original = normal[0]!.segments.find(segment => segment.kind === "rect");
    const scaled = zoomed[0]!.segments.find(segment => segment.kind === "rect");
    assert.ok(original?.kind === "rect" && scaled?.kind === "rect");
    assert.ok(original.width > 0 && original.height > 0);
    assert.equal(scaled.width, original.width * 1.5);
    assert.equal(scaled.height, original.height * 1.5);
  });
}
