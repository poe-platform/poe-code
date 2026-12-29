import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function render(attributes: string, args: string[], sdk: boolean) {
  const fs = createMemoryFuseFileSystem();
  const memoryBudget = new PdfMemoryBudget(32 * 1024 * 1024);
  const errors: string[] = [];
  try {
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    const context = {
      command: "wkhtmltopdf", args: ["--quiet", "--disable-smart-shrinking", ...args, "-", "/out.pdf"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal, memoryBudget,
      stdin: toByteSource(`<svg width="160" height="80"><rect x="10" y="10" width="40" height="20" ${attributes}/></svg>`),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(new TextDecoder().decode(bytes)); } },
    };
    const result = sdk ? await runWkhtmltopdf(context) : await createWkhtmltopdfCommand().execute(context);
    return { result, errors: errors.join(""), output: await readFuseFile(fs, "/out.pdf") };
  } finally {
    await fs.destroy();
    assert.equal(memoryBudget.liveBytes, 0);
  }
}

for (const sdk of [false, true]) {
  for (const args of [[], ["--grayscale"], ["--zoom", "1.5"]]) {
    test(`plain SVG rectangle has black fill and no stroke ${JSON.stringify(args)} through ${sdk ? "SDK" : "command"}`, async () => {
      const { result, errors, output } = await render("", args, sdk);
      assert.equal(result.exitCode, 0, errors);
      assert.equal(errors, "");
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const paths = pdf.getPage(0).evaluateDisplayList().paths;
      assert.equal(paths.length, 1);
      assert.deepEqual(paths[0]!.fillColor, { r: 0, g: 0, b: 0 });
      assert.equal(paths[0]!.strokeColor, undefined);
    });
  }

  for (const attribute of ['fill="red"', 'stroke="blue"']) {
    test(`unsupported SVG ${attribute} preserves the destination through ${sdk ? "SDK" : "command"}`, async () => {
      const { result, errors, output } = await render(attribute, [], sdk);
      assert.equal(result.exitCode, 1);
      assert.match(errors, /UNSUPPORTED_CAPABILITY/);
      assert.equal(new TextDecoder().decode(output), "KEEP");
    });
  }
}
