import { relative, sep } from "node:path";
import { expect, it } from "vitest";
import { resolvePrivateCommandBuild, resolveBrowserShellBuild } from "./bundle-safe-bash.mjs";
import { resolveBundleGraph } from "./bundle-graph.mjs";
import { build } from "esbuild";
import { runInNewContext, runInThisContext } from "node:vm";
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { scanPortableRuntime } from "../packages/package-lint/src/portable-runtime.js";
import { memLintFs, pkgJson } from "../packages/package-lint/src/fixtures.js";

it("bundles mcpfs against the canonical filesystem browser runtime", async () => {
  const root = process.cwd();
  const recipe = resolveBrowserShellBuild(root);
  const entry = recipe.entryPoints["commands/mcpfs/index.browser"];
  expect(entry).toBeDefined();
  const result = await build({ ...recipe,
    entryPoints: { mcpfs: entry },
    sourcemap: false,
  });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports)
    .filter(entry => entry.external).map(entry => entry.path);
  expect(imports).toContain("poe-code/safe-fs/core");
  expect(imports).not.toContain("poe-code/safe-fs");
});

it("bundles mcpfs for portable consumers and constructs it without network access", async () => {
  const root = process.cwd();
  const name = "safe-bash-command-mcpfs";
  const pkg = JSON.parse(readFileSync(path.join(root, "packages", name, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  const recipe = resolvePrivateCommandBuild(root,
    { [name]: manifest.poeCode.integration.privateWorkspaces[name] }, [{ dir: name, pkg }],
    { alias: {}, external: [], portable: true });
  const result = await build({ ...recipe, splitting: false, sourcemap: false, format: "iife", globalName: "mcpfs", metafile: true });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  const realm = { TextEncoder, TextDecoder, URL, Headers, AbortController, AbortSignal, structuredClone,
    fetch() { throw new Error("Construction must stay offline"); } };
  runInNewContext(result.outputFiles[0]!.text, realm);
  await runInNewContext(`
    const filesystem = mcpfs.createMcpFileSystem({servers: [{name: "docs", url: "https://example.com/mcp"}], fetch});
    mcpfs.mcpfsCommands();
    filesystem.destroy();
  `, realm);
});

it("keeps OpenSSL certificate dependencies inside its published portable bundle", async () => {
  const root = process.cwd();
  const name = "safe-bash-command-openssl";
  const pkg = JSON.parse(readFileSync(path.join(root, "packages", name, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  const recipe = resolvePrivateCommandBuild(root,
    { [name]: manifest.poeCode.integration.privateWorkspaces[name] }, [{ dir: name, pkg }],
    { alias: {}, external: ["safe-bash-contracts", "@poe-code/safe-fs", ...Object.keys(pkg.dependencies)], portable: true });
  const result = await build({ ...recipe, metafile: true, sourcemap: false });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports)
    .filter(entry => entry.external).map(entry => entry.path);
  expect(imports).not.toContain("@peculiar/x509");
  expect(imports).not.toContain("reflect-metadata/lite");
  expect(imports).toContain("safe-bash-contracts");
  expect(imports).toContain("#openssl-wasm");
  expect(imports.every(specifier => specifier === "safe-bash-contracts" || specifier === "#openssl-wasm" ||
    specifier.startsWith("safe-bash-contracts/") || specifier.startsWith("@poe-code/safe-fs/"))).toBe(true);
});

it.each([false, true])("keeps certificate encoding independent of ambient Buffer (minify=%s)", async minify => {
  const root = process.cwd();
  const name = "safe-bash-command-openssl";
  const pkg = JSON.parse(readFileSync(path.join(root, "packages", name, "package.json"), "utf8"));
  const profile = { version: pkg.version, dependencies: pkg.dependencies, devDependencies: pkg.devDependencies, portable: true };
  const options = resolvePrivateCommandBuild(root, { [name]: profile }, [{ dir: name, pkg }], { alias: {}, external: [], portable: true });
  const result = await build({ ...options, entryPoints: undefined, outdir: undefined, outfile: "/memory/certificates.js",
    splitting: false, sourcemap: false, format: "iife", minify,
    stdin: { resolveDir: root, contents: `
      import "reflect-metadata/lite";
      import { X509Certificate, X509CertificateGenerator } from "@peculiar/x509";
      globalThis.pending = (async () => {
        const keys = await crypto.subtle.generateKey({name: "ECDSA", namedCurve: "P-256"}, true, ["sign", "verify"]);
        const cert = await X509CertificateGenerator.createSelfSigned({name: "CN=portable.test", keys,
          signingAlgorithm: {name: "ECDSA", hash: "SHA-256"}}, crypto);
        const parsed = new X509Certificate(cert.toString("pem"));
        return parsed.subject === "CN=portable.test" && await parsed.verify({publicKey: keys.publicKey}, crypto);
      })();` },
  });
  const code = result.outputFiles[0]!.text;
  const files = memLintFs({
    "/repo/package.json": pkgJson({name: "root", private: true}),
    "/repo/packages/safe-bash-command-openssl/package.json": pkgJson({name, exports: {".": "./dist/index.js"}}),
    "/repo/packages/safe-bash-command-openssl/dist/index.js": code,
  });
  expect(await scanPortableRuntime(files, "/repo")).toEqual([]);
  const realm = { crypto: webcrypto, TextEncoder, TextDecoder, atob, btoa, Uint8Array, ArrayBuffer, DataView,
    pending: undefined as Promise<boolean> | undefined };
  Object.defineProperty(realm, "Buffer", { get() { throw new Error("Ambient Buffer must not be read"); } });
  runInNewContext(code, realm);
  expect(await realm.pending).toBe(true);
  expect(Object.hasOwn(realm, "process")).toBe(false);
});

it("admits portable workspaces and excludes native opt-ins from the portable build", () => {
  const root = process.cwd();
  const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  const profiles = manifest.poeCode.integration.privateWorkspaces;
  const workspaces = Object.keys(profiles).map(name => {
    const dir = name.split("/").at(-1)!;
    return { dir, pkg: JSON.parse(readFileSync(path.join(root, "packages", dir, "package.json"), "utf8")) };
  });
  const recipe = resolvePrivateCommandBuild(root, profiles, workspaces, { alias: {}, external: [], portable: true });
  for (const { dir, pkg } of workspaces) {
    if (["safe-bash-command-tesseract", "safe-bash-command-ocrmypdf"].includes(pkg.name)) {
      expect(profiles[pkg.name].portable).not.toBe(true);
      expect(recipe.entryPoints).not.toHaveProperty(dir + "/dist/index");
      expect(pkg.exports["."].browser).toBeNull();
      expect(pkg.exports["."].workerd).toBeNull();
      continue;
    }
    expect(profiles[pkg.name].portable, pkg.name).toBe(true);
    for (const [route, target] of Object.entries(pkg.exports) as [string, Record<string, string | null>][]) {
      if (Object.hasOwn(profiles[pkg.name].optionalModules ?? {}, route)) continue;
      const runtime = Object.entries(target).find(([condition]) => ["workerd", "worker", "browser", "import", "default"].includes(condition))?.[1];
      if (runtime === null) continue;
      expect(runtime, pkg.name + route).toBeTypeOf("string");
      expect(recipe.entryPoints, pkg.name + route).toHaveProperty(dir + "/" + runtime!.slice(2, -3));
    }
  }
  expect(recipe.conditions).toEqual(["workerd", "worker", "browser"]);
  expect(recipe.platform).toBe("browser");
});

it("preserves the portable export surface when canonical owners remain external", async () => {
  const root = process.cwd();
  const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  const names = await Promise.all([[], Object.keys(manifest.poeCode.integration.privateWorkspaces)].map(async external => {
    const options = resolveBrowserShellBuild(root, { external });
    const result = await build({ ...options, sourcemap: false, minifyWhitespace: true });
    const publicOutputs = new Set(Object.keys(options.entryPoints).map(name =>
      path.relative(root, path.join(options.outdir, name + ".js"))));
    const surface = Object.fromEntries(Object.entries(result.metafile!.outputs)
      .filter(([filename]) => publicOutputs.has(filename))
      .map(([filename, output]) => [filename, output.exports]));
    const commandExports = Object.keys(manifest.poeCode.integration.privateWorkspaces)
      // Playwright and structural search expose explicit opt-in subpaths outside core.
      .filter(name => name.startsWith("safe-bash-command-") && !["safe-bash-command-playwright-cli", "safe-bash-command-ast-grep", "safe-bash-command-tesseract", "safe-bash-command-ocrmypdf"].includes(name))
      .flatMap(name => {
        // Python exposes both python/python3 through its plural factory.
        if (name === "safe-bash-command-python") return ["pythonCommands", "createPythonCommands", "pythonExecutorCommands", "createPythonExecutorCommands"];
        if (name === "safe-bash-command-safejs") return ["safeJsCommands", "createSafeJsCommands"];
        const title = name.slice("safe-bash-command-".length).split("-")
          .map(word => word[0]!.toUpperCase() + word.slice(1)).join("");
        return [title[0]!.toLowerCase() + title.slice(1) + "Commands", `create${title}Command`, `create${title}Commands`];
      });
    expect(surface["packages/safe-bash/dist/core.browser.js"]).toEqual(expect.arrayContaining(commandExports));
    for (const entry of ["ast-grep.browser.js", "commands/ast-grep/index.browser.js"]) {
      expect(surface["packages/safe-bash/dist/" + entry]).toEqual(expect.arrayContaining(["astGrepCommands", "createAstGrepCommand", "createAstGrepCommands"]));
    }
    for (const [entry, exports] of Object.entries({
      "commands/graphviz/index.browser.js": ["createGraphvizCommands", "graphvizCommands", "createDotCommand", "createNeatoCommand", "createSvgoCommand", "parseDot"],
      "commands/audio/index.browser.js": ["createAudioCommands", "createFfprobeCommand", "createSoxCommand", "createSoxiCommand"],
      "audio-ast.browser.js": ["parseAudio", "encodeWav", "decodePcm"],
      "ts-ast.browser.js": ["parseCode", "findMatches", "matchPattern"],
    })) {
      expect(surface["packages/safe-bash/dist/" + entry]).toEqual(expect.arrayContaining(exports));
    }
    if (external.length) {
      const outputs = new Map(result.outputFiles.map(file => [file.path, file.text]));
      const entry = path.join(options.outdir, "commands/csplit/index.browser.js");
      const consumer = await build({
        stdin: { contents: `import * as api from ${JSON.stringify(entry)}; import { createCsplitCommand as canonical } from "safe-bash-command-csplit"; export { api, canonical };` },
        bundle: true, write: false, platform: "browser", format: "cjs",
        alias: { "poe-code/safe-fs/core": path.join(root, "packages/safe-fs/src/core.ts") },
        plugins: [{ name: "packed-csplit-identity", setup(builder) {
          builder.onResolve({ filter: /.*/ }, args => {
            if (args.path === "safe-bash-command-csplit") return { path: args.path, namespace: "owner" };
            const filename = path.resolve(path.dirname(args.importer), args.path);
            return outputs.has(filename) ? { path: filename, namespace: "artifact" } : undefined;
          });
          builder.onLoad({ filter: /.*/, namespace: "artifact" }, args => ({ contents: outputs.get(args.path)!, loader: "js" }));
          builder.onLoad({ filter: /.*/, namespace: "owner" }, () => ({ contents: "export function createCsplitCommand() { return {name: 'csplit'}; } export const createCsplitCommands = () => [createCsplitCommand()]; export const csplitCommands = () => ({}); export const evalSyncCsplit = () => '';", loader: "js" }));
        } }],
      });
      const module = { exports: {} as { api: { createCsplitCommand(): { name: string } }; canonical: unknown } };
      runInNewContext(consumer.outputFiles[0]!.text, { module, TextEncoder, TextDecoder, Uint8Array, AbortSignal });
      expect(module.exports.api.createCsplitCommand).toBe(module.exports.canonical);
      expect(module.exports.api.createCsplitCommand().name).toBe("csplit");
    }
    return surface;
  }));
  expect(names[1]).toEqual(names[0]);
}, 120_000);

it("shares canonical command factories across shell entrypoints", async () => {
  // One bundle avoids asking Vitest to transform the entire shell source graph.
  const root = process.cwd();
  const names = ["enable", "ls", "trash", "basenc"];
  const options = resolveBrowserShellBuild(root);
  const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  const workspaces = Object.keys(manifest.poeCode.integration.privateWorkspaces).map(name => {
    const dir = name.split("/").at(-1)!;
    return { dir, pkg: JSON.parse(readFileSync(path.join(root, "packages", dir, "package.json"), "utf8")) };
  });
  // Share source engines instead of rescanning each command's bundled copy.
  const graph = await resolveBundleGraph(root, workspaces);
  const result = await build({
    ...options, entryPoints: undefined, outdir: undefined, outfile: "/memory/command-identities.cjs",
    splitting: false, sourcemap: false, platform: "node", conditions: [], define: undefined, format: "cjs",
    plugins: [], external: [...options.external, "poe-code/safe-js/core"],
    logOverride: {"empty-import-meta": "silent", "ignored-bare-import": "silent"},
    alias: { ...graph.alias, ...Object.fromEntries(Object.entries(options.alias).map(([name, target]) => [name,
      target === "poe-code/safe-fs/core" ? path.join(root, "packages/safe-fs/src/core.ts") :
      target === "poe-code/safe-fs" ? path.join(root, "packages/safe-fs/src") : target])),
      "@poe-platform/safe-bash": path.join(root, "packages/safe-bash/src/index.ts"),
      "@poe-platform/safe-bash/core": path.join(root, "packages/safe-bash/src/core.ts"),
      "poe-code/safe-fs": path.join(root, "packages/safe-fs/src"),
      "poe-code/safe-fs/core": path.join(root, "packages/safe-fs/src/core.ts"),
      "@poe-code/xml-ast": path.join(root, "packages/xml-ast/src/index.ts"),
      ...Object.fromEntries(names.flatMap(name => [
        ["@poe-platform/safe-bash/commands/" + name, path.join(root, "packages/safe-bash/src/commands", name, "index.ts")],
        ["safe-bash-command-" + name, path.join(root, "packages/safe-bash-command-" + name, "src/index.ts")],
      ])),
    },
    stdin: {resolveDir: root, contents: `
      import * as api from "@poe-platform/safe-bash";
      import * as core from "@poe-platform/safe-bash/core";
      import * as browser from "./packages/safe-bash/src/core.browser.ts";
      ${names.map(name => `import * as ${name} from "safe-bash-command-${name}";
        import * as ${name}Entry from "@poe-platform/safe-bash/commands/${name}";`).join("\n")}
      export const identities = [${names.map(name => {
        const title = name[0]!.toUpperCase() + name.slice(1);
        // Static property access lets esbuild discard unrelated command exports.
        return ["api", "core", "browser", `${name}Entry`].map(entry => `
          ${entry}.create${title}Command === ${name}.create${title}Command &&
          ${entry}.create${title}Commands === ${name}.create${title}Commands &&
          ${entry}.${name}Commands === ${name}.${name}Commands`).join(" && ");
      }).join(",")}];
      export const commands = [api.createEnableCommand().name, api.createLsCommand().name,
        api.createTrashCommand().name, api.createBasencCommand().name];
      export const families = [api.createEnableCommands(), api.createLsCommands(),
        api.createTrashCommands(), api.createBasencCommands()].map(commands => commands.map(command => command.name));
      export const plugins = [api.trashCommands().name, api.basencCommands().name];
      export const standard = api.createStandardCommands().map(command => command.name);
    `},
  });
  const module = {exports: {} as {identities: boolean[]; commands: string[]; families: string[][]; plugins: string[]; standard: string[]}};
  runInThisContext(`(function(require, module, exports) {${result.outputFiles[0]!.text}\n})`)(createRequire(import.meta.url), module, module.exports);
  expect(module.exports.identities).toEqual([true, true, true, true]);
  expect(module.exports.commands).toEqual(["enable", "ls", "trash-put", "basenc"]);
  expect(module.exports.families).toEqual([["enable"], ["ls"], ["trash-put", "trash-list", "trash-restore"], ["basenc"]]);
  expect(module.exports.plugins).toEqual(["trash-commands", "basenc-commands"]);
  expect(module.exports.standard.filter(name => name === "ls")).toHaveLength(1);
  expect(module.exports.standard).not.toContain("basenc");
});

it("keeps root conditional runtimes unresolved until browser or workerd consumption", async () => {
  const options = resolveBrowserShellBuild(process.cwd(), {
    imports: { "#git-wasm": {
      workerd: "./packages/safe-bash-command-git/dist/runtime.workerd.js",
      default: "./packages/safe-bash-command-git/dist/runtime.js"
    } }
  });
  const result = await build({ ...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/consumer.js", splitting: false, inject: [],
    stdin: { contents: 'export { gitModule } from "#git-wasm";',
      resolveDir: path.join(process.cwd(), "packages/safe-bash-command-git") }
  });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports))
    .toEqual([{ path: "#git-wasm", kind: "import-statement", external: true }]);
  expect(Object.keys(result.metafile!.inputs)).toEqual(["<stdin>"]);
});

it.each([false, true])("keeps copied private runtime assets inside a publishable workspace (portable=%s)", async portable => {
  const name = "safe-bash-command-example";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {}, portable };
  const pkg = { name, version: profile.version, dependencies: {}, devDependencies: {}, private: true, type: "module",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } };
  const options = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg }], { alias: {}, external: [], portable });
  const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const result = await build({ ...options, metafile: true, plugins: [{ name: "fixture", setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => ({ path: args.path, namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => args.path.endsWith(".wasm")
      ? { contents: bytes, loader: "copy" }
      : { contents: args.path.endsWith("buffer.mjs") ? "" : 'import binary from "./engine.wasm"; export { binary };', loader: "js" });
  } }] });
  const asset = result.outputFiles!.find(file => file.path.endsWith(".wasm"))!;
  expect(asset.contents).toEqual(bytes);
  const relative = path.posix.relative("/repo/packages", asset.path).split("/");
  expect(["safe-bash", name]).toContain(relative[0]);
  expect(relative[1]).toBe("dist");
  const entry = result.outputFiles!.find(file => file.path.endsWith("/dist/index.js"))!;
  expect(entry.text).toContain(path.posix.relative(path.posix.dirname(entry.path), asset.path));
});

it.each(["browser", "workerd", "require"])("rejects an unprepared private command %s export", condition => {
  const name = "safe-bash-command-example";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {} };
  const pkg = {
    name, ...profile, private: true, type: "module",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js", [condition]: "./dist/alternate.js" } },
  };
  expect(() => resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg }], { alias: {}, external: [] }))
    .toThrow("Unsupported private command export condition");
});

it("runs portable Lua filters without Node globals or builtins", async () => {
  const { define, plugins } = resolveBrowserShellBuild(process.cwd());
  const result = await build({
    stdin: { contents: `import {createLuaFilterCapability} from "./packages/safe-bash-command-pandoc/src/lua-filters.ts";
      const filter = createLuaFilterCapability(async () => new TextEncoder().encode('function Str(el) el.text = string.upper(el.text); return el end'));
      globalThis.pending = filter.apply({metadata: {}, resources: [], blocks: [{t:"Para",c:[{t:"Str",c:"portable"}]}]}, {kind:"lua",path:"upper.lua"}, {to:"plain", checkpoint(){}, charge(){}, bound(){}, async cooperate(){}}).then(document => {globalThis.result = document.blocks[0].c[0].c;});`, resolveDir: process.cwd() },
    bundle: true, platform: "browser", format: "iife", write: false, define, plugins, external: ["fengari"],
  });
  const context = { TextEncoder, TextDecoder, Uint8Array, result: undefined, pending: undefined };
  runInNewContext(result.outputFiles[0]!.text, context, { contextCodeGeneration: { strings: false, wasm: false } });
  await context.pending;
  expect(context.result).toBe("PORTABLE");
});

it("initializes command factories also referenced by a lazy workspace import", async () => {
  const result = await build({
    stdin: { contents: `import {createSsconvertCommand} from "./packages/safe-bash/src/commands/ssconvert/index.ts";
      globalThis.command = createSsconvertCommand();
      globalThis.load = () => import("./packages/safe-bash-command-ssconvert/src/index.ts");`, resolveDir: process.cwd() },
    bundle: true, platform: "node", format: "esm", write: false, packages: "external", alias: {"safe-bash-command-ssconvert": process.cwd() + "/packages/safe-bash-command-ssconvert/src/index.ts"},
  });
  expect(result.outputFiles[0]!.text.split("globalThis.command =")[0]).toMatch(/init_(?:src|index)\w*\(\);/);
});

it("preserves spreadsheet SDK exports through its split workspace prebundle", async () => {
  const surfaces = await Promise.all(["src/index.ts", "dist/index.js"].map(async entry => {
    const result = await build({
      entryPoints: [path.join(process.cwd(), "packages/safe-bash-command-ssconvert", entry)],
      bundle: true, write: false, platform: "browser", format: "esm", metafile: true,
      external: ["@poe-code/safe-fs", "safe-bash-contracts"],
    });
    return Object.values(result.metafile!.outputs).find(output => output.entryPoint)!.exports;
  }));
  expect(surfaces[0]).toEqual(expect.arrayContaining(["chartDataTypes", "createFormattingCapability", "sheetObjects", "sylkGrammar"]));
  expect(surfaces[1]).toEqual(surfaces[0]);
  const consumer = await build({
    stdin: { contents: `import { SsconvertError, createFormattingCapability } from "./packages/safe-bash-command-ssconvert/dist/index.js";
      import { SsconvertError as canonicalError } from "@poe-code/spreadsheet-ast/errors";
      import { createFormattingCapability as canonicalFormatting } from "@poe-code/spreadsheet-engine/formatting";
      export { SsconvertError, canonicalError, createFormattingCapability, canonicalFormatting };`, resolveDir: process.cwd() },
    bundle: true, write: false, platform: "browser", format: "cjs",
  });
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(consumer.outputFiles[0]!.text, { module, TextEncoder, TextDecoder, AbortController, AbortSignal, atob });
  expect(module.exports.SsconvertError).toBe(module.exports.canonicalError);
  expect(module.exports.createFormattingCapability).toBe(module.exports.canonicalFormatting);
});

it("keeps copied WASM assets inside a package dist directory", async () => {
  const name = "safe-bash-command-example";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {} };
  const pkg = {
    name, ...profile, private: true, type: "module",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
  };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg }], { alias: {}, external: [] });
  const result = await build({ ...recipe, plugins: [{
    name: "memory-wasm-fixture",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => ({ path: args.path, namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => args.path.endsWith(".wasm")
        ? { contents: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0), loader: "copy" }
        : { contents: 'import binary from "./module.wasm"; export { binary };', loader: "js" });
    },
  }] });
  const asset = result.outputFiles.find(file => file.path.endsWith(".wasm"));
  expect(asset).toBeDefined();
  expect(relative("/repo", asset!.path).split(sep).slice(0, 3)).toEqual(["packages", "safe-bash", "dist"]);
});

it("keeps workspace subpath imports external in portable private command builds", () => {
  const name = "safe-bash-command-git";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {}, portable: true };
  const pkg = {
    name, version: "0.0.1", dependencies: {}, devDependencies: {}, private: true, type: "module",
    imports: { "#git-wasm": { types: "./src/runtime.ts", workerd: "./dist/runtime.workerd.js", default: "./dist/runtime.js" } },
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
  };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg }], { alias: {}, external: ["@poe-platform/safe-fs"], portable: true });
  expect(recipe?.external).toEqual(["@poe-platform/safe-fs", "#git-wasm"]);
});

it.each([false, true])("preserves private conditional imports for consumers (portable=%s)", async portable => {
  const name = "safe-bash-command-example";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {}, portable };
  const pkg = {
    name, ...profile, private: true, type: "module",
    imports: { "#command-runtime-regression": { workerd: "./dist/worker.js", default: "./dist/node.js" } },
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
  };
  const recipe = resolvePrivateCommandBuild(process.cwd(), { [name]: profile }, [{ dir: name, pkg }], { alias: {}, external: [], portable });
  const result = await build({
    ...recipe, entryPoints: undefined, outdir: undefined, outfile: "/memory/command.js",
    splitting: false, inject: [],
    stdin: { contents: 'export { runtime } from "#command-runtime-regression";', resolveDir: process.cwd() },
  });
  expect(result.outputFiles.find(file => file.path.endsWith(".js"))!.text).toContain('from "#command-runtime-regression"');
});

it("retains the host environment warning in portable runtimes with Node compatibility", async () => {
  const options = resolveBrowserShellBuild(import.meta.dirname + "/..");
  const result = await build({ ...options, entryPoints: undefined, inject: [],
    stdin: { contents: 'import { warnIfHostProcessEnv } from "./packages/safe-bash/src/shell/env-warning.ts"; export { warnIfHostProcessEnv };', resolveDir: import.meta.dirname + "/.." },
    splitting: false, format: "cjs", sourcemap: false
  });
  const module = { exports: {} as { warnIfHostProcessEnv(env: Record<string, string>): void } };
  const env = { TOKEN: "synthetic" };
  const warnings: string[] = [];
  runInNewContext(result.outputFiles![0]!.text, { module, process: { env }, console: { warn: (message: string) => warnings.push(message) } });
  module.exports.warnIfHostProcessEnv(env);
  module.exports.warnIfHostProcessEnv(env);
  module.exports.warnIfHostProcessEnv({ ...env });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("secret bindings");
});


it("keeps portable private Git factories importable outside Workers", async () => {
  const name = "safe-bash-command-git";
  const { default: pkg } = await import("../packages/safe-bash-command-git/package.json", { with: { type: "json" } });
  const profile = { version: pkg.version, dependencies: pkg.dependencies, devDependencies: pkg.devDependencies, portable: true };
  const options = resolvePrivateCommandBuild(import.meta.dirname + "/..", { [name]: profile }, [{ dir: name, pkg }], { alias: {}, external: ["safe-bash-contracts", "@poe-code/safe-fs/core"], portable: true });
  const result = await build({ ...options, metafile: true });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.filter(entry => entry.path.endsWith(".wasm"))).toEqual([]);
});


it("keeps Node prebundling out of portable image command artifacts", async () => {
  const name = "safe-bash-command-sips";
  const { default: pkg } = await import("../packages/safe-bash-command-sips/package.json", { with: { type: "json" } });
  const profile = { version: pkg.version, dependencies: pkg.dependencies, devDependencies: pkg.devDependencies, portable: true };
  const options = resolvePrivateCommandBuild(import.meta.dirname + "/..", { [name]: profile }, [{ dir: name, pkg }], { alias: {}, external: ["safe-bash-contracts", "@poe-code/safe-fs/core", "node:*"], portable: true });
  const result = await build({ ...options, metafile: true });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.filter(entry => entry.path.startsWith("node:"))).toEqual([]);
});

// A root re-export must not retain asynchronous command engines when unused.
it.each([
  ["cmp", "createCmpCommand", "buildCmpCommand"],
  ["truncate", "createTruncateCommand", "createDefinition"],
])("tree-shakes the unselected %s factory after ESM packaging", async (command, factory, implementation) => {
  const packed = await build({
    entryPoints: [`packages/safe-bash-command-${command}/src/index.ts`],
    bundle: true, format: "esm", platform: "browser", packages: "external", write: false,
  });
  for (const selected of [false, true]) {
    const consumer = await build({
      stdin: { contents: selected ? `export { ${factory} } from "packed-command";` : 'import "packed-command"; export const marker = true;' },
      bundle: true, format: "esm", platform: "browser", packages: "external", write: false,
      plugins: [{ name: "packed-command", setup(builder) {
        builder.onResolve({ filter: /^packed-command$/ }, () => ({ path: "command", namespace: "packed" }));
        builder.onResolve({ filter: /.*/, namespace: "packed" }, args => ({ path: args.path, external: true }));
        builder.onLoad({ filter: /.*/, namespace: "packed" }, () => ({ contents: packed.outputFiles[0]!.text }));
      } }],
    });
    expect(consumer.outputFiles[0]!.text.includes(`function ${implementation}(`)).toBe(selected);
  }
});

it("shares the canonical filesystem for internal runtime-core imports", async () => {
  const options = resolveBrowserShellBuild(process.cwd());
  const result = await build({ ...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/runtime-core.js", splitting: false, inject: [], sourcemap: false,
    stdin: { contents: 'export { readFuseFile as internal } from "@poe-code/safe-fs/runtime-core"; export { readFuseFile as publicCore } from "@poe-code/safe-fs/core";', resolveDir: process.cwd() }
  });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.every(item => item.external)).toBe(true);
  expect([...new Set(imports.map(item => item.path))]).toEqual(["poe-code/safe-fs/core"]);
  expect(Object.keys(result.metafile!.inputs)).toEqual(["<stdin>"]);
});

it("accepts identical browser and workerd targets for a qualified portable command", () => {
  const name = "safe-bash-command-example";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {}, portable: true };
  const pkg = { name, ...profile, private: true, type: "module",
    exports: { ".": { types: "./dist/index.d.ts", workerd: "./dist/index.js", browser: "./dist/index.js", import: "./dist/index.js" } } };
  expect(resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg }],
    { alias: {}, external: [], portable: true })?.platform).toBe("browser");
});

it("prepares portable conditional entries without falling through blocked host exports", () => {
  const name = "safe-bash-command-example";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {}, portable: true };
  const pkg = { name, ...profile, private: true, type: "module", exports: {
    ".": { types: { browser: "./dist/index.browser.d.ts", default: "./dist/index.d.ts" },
      browser: "./dist/index.browser.js", import: "./dist/index.js" },
    "./server": { types: "./dist/server.d.ts", browser: null, node: "./dist/server.js", default: null },
    "./shared": { types: "./dist/shared.d.ts", default: "./dist/shared.js" },
  } };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, [{ dir: name, pkg }],
    { alias: {}, external: [], portable: true });
  expect(recipe.entryPoints).toEqual({
    [name + "/dist/index.browser"]: "/repo/packages/" + name + "/src/index.browser.ts",
    [name + "/dist/shared"]: "/repo/packages/" + name + "/src/shared.ts",
  });
});

// These engines and command owners ship through Safe Bash, with shared Rust assets.
it.each([
  "graphviz-ast", "audio-ast", "ts-ast", "safe-bash-graphviz-engine",
  "safe-bash-command-dot", "safe-bash-command-neato", "safe-bash-command-svgo",
  "safe-bash-command-audio", "safe-bash-command-ffprobe", "safe-bash-command-sox",
  "safe-bash-command-soxi", "safe-bash-command-ast-grep", "safe-bash-command-rgrep",
])("ships %s as a self-contained private bundle", async directory => {
  const root = process.cwd();
  const pkg = JSON.parse(readFileSync(path.join(root, "packages", directory, "package.json"), "utf8"));
  expect(pkg.private).toBe(true);
  const manifest = JSON.parse(readFileSync(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  const profiles = manifest.poeCode.integration.privateWorkspaces;
  for (const [name, specifier] of Object.entries(pkg.dependencies)) {
    expect(["safe-bash-checksum-engine", "safe-bash-byte-codec-engine", "safe-bash-compression-engine"]).toContain(name);
    expect(specifier).toBe(`npm:@poe-platform/${name}@${profiles[name].version}`);
  }
  const result = await build({
    entryPoints: [path.join(root, "packages", directory, "dist/index.js")],
    bundle: true, packages: "external", platform: "browser", format: "esm",
    write: false, metafile: true,
  });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.filter(entry => !["safe-bash-contracts", "safe-bash-checksum-engine", "safe-bash-byte-codec-engine", "safe-bash-compression-engine"].some(
    name => entry.path === name || entry.path.startsWith(name + "/")))).toEqual([]);
  for (const entry of imports) {
    const name = entry.path.split("/")[0]!;
    if (name === "safe-bash-contracts") continue;
    expect(pkg.dependencies[name] ?? pkg.devDependencies[name]).toBe(`npm:@poe-platform/${name}@${profiles[name].version}`);
  }
  expect(Object.keys(result.metafile!.inputs)).toHaveLength(1);
  const portable = await build({
    entryPoints: [path.join(root, "packages", directory, "dist/index.js")],
    bundle: true, platform: "browser", conditions: ["workerd"], format: "esm",
    external: ["safe-bash-contracts", "safe-bash-contracts/*"],
    loader: { ".wasm": "copy" }, outdir: "/memory/private-bundle", write: false, metafile: true,
  });
  const portableImports = Object.values(portable.metafile!.outputs).flatMap(output => output.imports);
  expect(portableImports.filter(entry => entry.external && entry.path !== "safe-bash-contracts" &&
    !entry.path.startsWith("safe-bash-contracts/"))).toEqual([]);
  for (const entry of portableImports.filter(entry => !entry.external)) {
    expect(portable.metafile!.outputs[entry.path]).toBeDefined();
  }
});

it("keeps SQLite out of the stateless LLM command graph", async () => {
  const result = await build({
    stdin: { contents: 'export { llmCommands } from "./packages/safe-bash-command-llm/src/index.ts";', resolveDir: process.cwd() },
    bundle: true, format: "esm", platform: "browser", packages: "external", write: false, metafile: true,
  });
  const imports = Object.values(result.metafile.outputs).flatMap(output => output.imports);
  expect(imports.filter(entry => entry.path.startsWith("safe-bash-sqlite-engine"))).toEqual([]);
});

it("keeps the document converter loader conditional and separates browser bytes from workerd modules", async () => {
  const root = process.cwd();
  const options = resolveBrowserShellBuild(root);
  const common = await build({ ...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/converter.js", splitting: false,
    stdin: { resolveDir: root, contents: 'export { convert } from "@poe-code/document-converter-rust";' },
  });
  expect(Object.values(common.metafile!.outputs).flatMap(output => output.imports))
    .toEqual([{ path: "#document-converter-wasm", kind: "import-statement", external: true }]);
  expect(Object.keys(common.metafile!.inputs).some(filename => filename.endsWith(".wasm") || filename.endsWith("/wasm.js"))).toBe(false);

  const result = await build({ ...options, entryPoints: Object.fromEntries(
    Object.entries(options.entryPoints).filter(([name]) => name.startsWith("document-converter/"))),
  });
  const outputs = result.metafile!.outputs;
  const reachable = (suffix: string) => {
    const start = Object.keys(outputs).find(filename => filename.endsWith(suffix))!;
    const seen = new Set<string>(), pending = [start];
    while (pending.length) {
      const filename = pending.pop()!;
      if (seen.has(filename)) continue;
      seen.add(filename);
      for (const edge of outputs[filename]?.imports ?? []) if (!edge.external) pending.push(edge.path);
    }
    return seen;
  };
  const browser = reachable("/document-converter/module.js");
  const workerd = reachable("/document-converter/module.workerd.js");
  expect([...browser].some(filename => filename.endsWith(".wasm"))).toBe(false);
  expect([...workerd].some(filename => filename.endsWith(".wasm"))).toBe(true);
  expect([...workerd].some(filename => Object.keys(outputs[filename]?.inputs ?? {}).some(input => input.endsWith("/wasm.js")))).toBe(false);
});
