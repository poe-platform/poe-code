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

it.each(["browser", "workerd"] as const)("writes and reads encrypted PDFs with shared WASM in %s", async condition => {
  const contents = `import { PdfDocument } from "./packages/pdf-ast/src/index.ts";
    export function result() {
      return [3, 6].map(revision => {
        const doc = PdfDocument.create();
        doc.addPage().drawText("Shared Rust PDF crypto", { x: 20, y: 30 });
        const bytes = doc.save({ encrypt: { revision, userPassword: "reader", ownerPassword: "owner" } });
        const text = ["reader", "owner"].map(password => PdfDocument.load(bytes, { password }).extractText());
        let rejected = false;
        try { PdfDocument.load(bytes, { password: "wrong" }); } catch { rejected = true; }
        return { text, rejected };
      });
    }`;
  const bundle = await build({
    stdin: { contents, resolveDir: root }, bundle: true, write: false,
    format: condition === "browser" ? "iife" : "esm", platform: "browser", conditions: [condition],
    ...(condition === "browser" ? {globalName: "pdf"} : {}),
    loader: { ".wasm": "copy" }, outdir: path.join(root, "out/pdf-worker"),
  });
  const expected = [3, 6].map(() => ({text: ["Shared Rust PDF crypto", "Shared Rust PDF crypto"], rejected: true}));
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, crypto, atob, btoa, AbortSignal, AbortController, performance, queueMicrotask,
      pdf: undefined as {result(): unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(context.pdf!.result()).toEqual(expected);
    return;
  }
  expect(bundle.outputFiles!.some(file => file.path.endsWith(".wasm"))).toBe(true);
  const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result());}};'),
  });
  try {
    expect(await (await runtime.dispatchFetch("https://pdf.test")).json()).toEqual(expected);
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
