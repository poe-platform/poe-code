import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {expect, it} from "vitest";

it.each([
  ["bun", "module.bun.js"],
  ["workerd", "module.workerd.js"],
  ["node", "module.js"],
])("selects the packaged %s loader without mixing runtime assets", async (condition, loader) => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
    bundle: true, splitting: true, platform: "neutral", format: "esm", target: "esnext",
    conditions: [condition], loader: {".wasm": "copy"},
    outdir: "/memory/document-converter", write: false, metafile: true,
  });
  const inputs = Object.keys(result.metafile!.inputs);
  expect(inputs.some(input => input.endsWith("/" + loader))).toBe(true);
  expect(inputs.some(input => input.endsWith("/wasm.js"))).toBe(condition === "node");
  const assets = result.outputFiles!.filter(file => file.path.endsWith(".wasm"));
  expect(assets).toHaveLength(condition === "node" ? 0 : 1);
  if (assets.length) {
    const bytes = await readFile(new URL("../dist/document_converter_rust.wasm", import.meta.url));
    expect(createHash("sha256").update(assets[0]!.contents).digest("hex"))
      .toBe(createHash("sha256").update(bytes).digest("hex"));
  }
  if (condition === "bun") {
    const source = result.outputFiles!.filter(file => file.path.endsWith(".js")).map(file => file.text).join("\n");
    expect(source).toContain('type: "file"');
    expect(source).toContain("Bun.file(");
    expect(source).not.toContain("atob(");
  }
});
