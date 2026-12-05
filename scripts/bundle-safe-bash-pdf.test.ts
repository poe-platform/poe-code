import path from "node:path";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { build, transformSync, type BuildResult } from "esbuild";
import { beforeAll, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import { resolvePrivateCommandBuild } from "./bundle-safe-bash.mjs";
import { workerdBundle } from "./workerd-bundle.fixture.js";

const root = process.cwd();
const pkg = JSON.parse(readFileSync(path.join(root, "packages/pdf-ast/package.json"), "utf8"));
const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
let artifact: BuildResult;

beforeAll(async () => {
  const recipe = resolvePrivateCommandBuild(root,
    { [pkg.name]: manifest.poeCode.integration.privateWorkspaces[pkg.name] },
    [{ dir: "pdf-ast", pkg }],
    { alias: {}, external: ["@poe-code/safe-fs", "@poe-code/safe-fs/*"], portable: true });
  artifact = await build({ ...recipe, sourcemap: false, metafile: true });
});

it("writes and reads encrypted PDFs with shared WASM in Workerd", async () => {
  const bundle = await build({
    stdin: { contents: 'export { PdfDocument } from "./packages/pdf-ast/src/index.ts";', resolveDir: root },
    bundle: true, write: false, format: "esm", platform: "browser", conditions: ["workerd"],
    loader: { ".wasm": "copy" }, outdir: path.join(root, "out/pdf-worker"),
  });
  expect(bundle.outputFiles!.some(file => file.path.endsWith(".wasm"))).toBe(true);
  const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(bundle, `export default { fetch() {
      const results = [3, 6].map(revision => {
        const doc = api.PdfDocument.create();
        doc.addPage().drawText("Shared Rust PDF crypto", { x: 20, y: 30 });
        const bytes = doc.save({ encrypt: { revision, userPassword: "reader", ownerPassword: "owner" } });
        const text = ["reader", "owner"].map(password => api.PdfDocument.load(bytes, { password }).extractText());
        let rejected = false;
        try { api.PdfDocument.load(bytes, { password: "wrong" }); } catch { rejected = true; }
        return { text, rejected };
      });
      return Response.json(results);
    } };`),
  });
  try {
    expect(await (await runtime.dispatchFetch("https://pdf.test")).json()).toEqual([3, 6].map(() => ({
      text: ["Shared Rust PDF crypto", "Shared Rust PDF crypto"], rejected: true,
    })));
  } finally {
    await runtime.dispose();
  }
});

it.each([
  { name: "cosNull", budget: 512, arguments: [], expected: { kind: "null" } },
  // Formatting includes bidi tables and physical-layout handling. Keep the
  // bound small enough to catch retention of the full PDF parser/render graph.
  { name: "formatExtractedPageText", budget: 20 * 1024,
    arguments: [{ pageIndex: 0, width: 100, height: 100, blocks: [], tables: [] }], expected: "" },
])("tree-shakes the published PDF graph for $name", async probe => {
  const files = new Map(artifact.outputFiles!.map(file => [file.path, file.contents]));
  const result = await build({
    stdin: { contents: `export { ${probe.name} } from "./packages/pdf-ast/dist/index.js";`, resolveDir: root },
    bundle: true, write: false, minify: true, format: "esm", metafile: true,
    outdir: path.join(root, "out/pdf-tree-shaking"),
    plugins: [{ name: "published-pdf-graph", setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => {
        const target = path.resolve(args.resolveDir, args.path);
        if (!files.has(target)) return { path: args.path, external: true };
        return { path: target, namespace: "artifact", sideEffects:
          target.includes("/pdf-ast/") ? pkg.sideEffects !== false : false };
      });
      builder.onLoad({ filter: /.*/, namespace: "artifact" }, args => ({
        contents: files.get(args.path)!, resolveDir: path.dirname(args.path),
        loader: args.path.endsWith(".wasm") ? "copy" : "js",
      }));
    } }],
  });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  expect(result.outputFiles![0]!.contents.length).toBeLessThan(probe.budget);
  const context = { pdf: undefined as Record<string, (...args: unknown[]) => unknown> | undefined };
  runInNewContext(transformSync(result.outputFiles![0]!.text, { format: "iife", globalName: "pdf" }).code, context);
  expect(context.pdf![probe.name]!(...probe.arguments)).toEqual(probe.expected);
});
