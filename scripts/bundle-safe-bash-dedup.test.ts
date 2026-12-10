import { expect, it } from "vitest";
import { build } from "esbuild";
import { resolvePrivateCommandBuild } from "./bundle-safe-bash.mjs";
import { resolveBrowserShellBuild } from "./bundle-safe-bash.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { transformSync } from "esbuild";

it("shares Python failure identity with copied Node-only executor entries", async () => {
  const root = process.cwd();
  const name = "safe-bash-command-python";
  const directory = path.join(root, "packages", name);
  const pkg = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  const recipe = resolvePrivateCommandBuild(root, { [name]: manifest.poeCode.integration.privateWorkspaces[name] },
    [{ dir: name, pkg }], { alias: {}, external: [], portable: true });
  const diagnostics = readFileSync(path.join(directory, "src/diagnostics.ts"), "utf8");
  const result = await build({ ...recipe, sourcemap: false, plugins: [{
    name: "python-entry-boundary",
    setup(builder) {
      builder.onLoad({ filter: /safe-bash-command-python\/src\/.*\.ts$/ }, args => ({
        contents: args.path.endsWith("/diagnostics.ts") ? diagnostics
          : args.path.endsWith("/index.ts") ? 'export { PythonFailure } from "./diagnostics.js";' : "export {};",
        loader: "ts", resolveDir: path.dirname(args.path),
      }));
    },
  }] });
  const files = new Map(result.outputFiles.map(file => [file.path, file.text]));
  const diagnosticEntry = path.join(directory, "dist/diagnostics.js");
  // Unbundled Node-only entries retain relative imports. Packaging copies any
  // dependency that was not emitted by the portable graph.
  if (!files.has(diagnosticEntry)) files.set(diagnosticEntry, transformSync(diagnostics, { loader: "ts", format: "esm" }).code);
  const consumer = await build({
    stdin: { contents: `import { PythonFailure } from ${JSON.stringify(path.join(directory, "dist/index.js"))};
      import { PythonFailure as DockerFailure } from ${JSON.stringify(diagnosticEntry)};
      export const failure = new DockerFailure("deadline");
      export const recognized = failure instanceof PythonFailure;`, resolveDir: root },
    bundle: true, format: "esm", write: false, plugins: [{
      name: "packed-python-graph",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => ({ path: path.resolve(args.resolveDir, args.path), namespace: "packed" }));
        builder.onLoad({ filter: /.*/, namespace: "packed" }, args => ({ contents: files.get(args.path)!, resolveDir: path.dirname(args.path) }));
      },
    }],
  });
  const output = await import("data:text/javascript;base64," + Buffer.from(consumer.outputFiles[0]!.text).toString("base64"));
  expect(output.recognized).toBe(true);
  expect(output.failure.category).toBe("deadline");
  expect(output.failure.message).toContain("host deadline");
});

it("tree-shakes unused OCR imports without a native or model payload", async () => {
  const result = await build({
    stdin: { contents: 'import { recognize } from "@poe-platform/tesseract"; export const answer = 42;', resolveDir: process.cwd() },
    bundle: true, platform: "node", format: "esm", write: false, metafile: true,
  });
  expect(result.outputFiles[0]!.text).not.toContain("tesseract");
  expect(result.outputFiles[0]!.text).not.toContain("traineddata");
  expect(result.outputFiles[0]!.text.length).toBeLessThan(100);
});

it("leaves optional native peers external even when a workspace alias exists", async () => {
  const name = "safe-bash-command-ocr";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {},
    peerDependencies: { "native-ocr": "^1.0.0" }, peerDependenciesMeta: { "native-ocr": { optional: true } } };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg: {
    name, ...profile, private: true, type: "module",
    exports: { ".": { types: "./dist/index.d.ts", browser: null, workerd: null, import: "./dist/index.js" } },
  } }], { alias: { "native-ocr": "/repo/native/index.js" }, external: [] });
  expect(recipe!.alias).not.toHaveProperty("native-ocr");
  expect(recipe!.external).toContain("native-ocr");
});

it.each(["shell-entry.ts", "core.browser.ts"])("provides a shell and composable registry without optional command engines through %s", async entry => {
  const root = process.cwd();
  const options = resolveBrowserShellBuild(root);
  const result = await build({ ...options, entryPoints: undefined, outdir: undefined, splitting: false,
    outfile: "/memory/shell.js", sourcemap: false,
    stdin: { contents: `export { Shell, CommandRegistry, createCommandArguments } from "./packages/safe-bash/src/${entry}";`, resolveDir: root },
  });
  const inputs = Object.values(result.metafile!.outputs).flatMap(output => Object.entries(output.inputs)
    .filter(([, input]) => input.bytesInOutput > 0).map(([filename]) => filename));
  const forbidden = ["tesseract", "ocrmypdf", "pdf-ast", "spreadsheet", "ssconvert", "ffmpeg", "git-rust", "wasm.generated", "/commands/python/", "/commands/llm/"];
  expect(inputs.filter(input => forbidden.some(name => input.includes(name)))).toEqual([]);
  expect(result.outputFiles[0]!.text).toContain("class");
});

it("bundles private commands from their module graph so selected commands share an engine", async () => {
  const names = ["safe-bash-command-first", "safe-bash-command-second"];
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {} };
  const recipe = resolvePrivateCommandBuild("/repo", Object.fromEntries(names.map(name => [name, profile])), names.map(name => ({
    dir: name, pkg: { name, ...profile, private: true, type: "module", exports: {
      ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    } },
  })), { alias: {}, external: [] });
  const result = await build({ ...recipe, sourcemap: false, metafile: true, plugins: [{
    name: "memory-command-graph",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => ({ path: args.path, namespace: "memory" }));
      builder.onLoad({ filter: /.*/, namespace: "memory" }, args => ({
        // Model the independently bundled workspace outputs: the same engine
        // has lost its original module identity in each dist entry.
        contents: args.path === "engine" ? 'export const engine = () => "shared-engine-sentinel";'
          : args.path.includes("/src/") ? 'export { engine } from "engine";'
          : 'export const engine = () => "shared-engine-sentinel";',
        loader: "js",
      }));
    },
  }] });
  const outputs = result.outputFiles.map(file => file.text).join("\n");
  expect(outputs.split("shared-engine-sentinel").length - 1).toBe(1);
  expect(Object.keys(result.metafile!.inputs)).toContain("memory:engine");
});

it("retains explicitly prebuilt entrypoints for workspaces that transform their runtime", () => {
  const name = "safe-bash-command-transformed";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {} };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg: {
    name, ...profile, private: true, type: "module", poeCode: { bundle: { prebuilt: true } },
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
  } }], { alias: {}, external: [] });
  expect(recipe!.entryPoints[name + "/dist/index"]).toBe("/repo/packages/" + name + "/dist/index.js");
});

it("admits a scoped portable engine as the canonical public owner", () => {
  const name = "@poe-code/example-engine";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {}, portable: true };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: "example-engine", pkg: {
    name, ...profile, private: true, type: "module",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
  } }], { alias: {}, external: [name], portable: true });
  expect(recipe!.entryPoints["example-engine/dist/index"]).toBe("/repo/packages/example-engine/src/index.ts");
});

it("shares the published filesystem core for runtime-core imports", async () => {
  const root = process.cwd();
  const recipe = resolveBrowserShellBuild(root);
  const result = await build({ ...recipe, entryPoints: undefined, outdir: undefined, splitting: false,
    outfile: "/memory/core.js", sourcemap: false,
    stdin: { contents: 'export { readFuseFile } from "@poe-code/safe-fs/runtime-core";', resolveDir: root }
  });
  expect(result.metafile!.outputs[Object.keys(result.metafile!.outputs)[0]!]!.imports)
    .toContainEqual(expect.objectContaining({ path: "poe-code/safe-fs/core", external: true }));
});
