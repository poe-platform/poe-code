import { readFileSync } from "node:fs";
import { createFsFromVolume, Volume } from "memfs";
import ts from "typescript";
vi.mock("../packages/package-lint/dist/bundle-policy.js", async () => import("../packages/package-lint/src/bundle-policy.js"));
import { it, expect, vi } from "vitest";
import { build } from "esbuild";
import path, { relative, sep } from "node:path";
import { resolvePrivateCommandBuild, resolveBrowserShellBuild } from "./bundle-safe-bash.mjs";
const root = process.cwd();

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

it("builds admitted optional peers, omits optional modules, and rejects peer profile drift", () => {
  const name = "safe-bash-command-yq";
  const profile = { version: "0.0.1", dependencies: {}, devDependencies: {}, portable: true,
    peerDependencies: { yaml: "2.9.0" }, peerDependenciesMeta: { yaml: { optional: true } },
    optionalModules: { "./mike": "./dist/commands/yq/mike.js" } };
  const pkg = { name, ...structuredClone(profile), private: true, type: "module", exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./mike": { types: "./dist/mike.d.ts", import: "./dist/mike.js" }
  } };
  const workspaces = [{ dir: name, pkg }];
  const options = { alias: {}, external: [], portable: true };
  const recipe = resolvePrivateCommandBuild("/repo", { [name]: profile }, workspaces, options);
  expect(recipe!.entryPoints).toHaveProperty("safe-bash-command-yq/dist/index");
  expect(recipe!.entryPoints).not.toHaveProperty("safe-bash-command-yq/dist/mike");
  expect(recipe!.external).toContain("yaml");
  pkg.peerDependencies.yaml = "unadmitted";
  expect(() => resolvePrivateCommandBuild("/repo", { [name]: profile }, workspaces, options)).toThrow("profile mismatch");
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

it("preserves explicitly external private owners before applying browser source aliases", async () => {
  const external = ["safe-bash-contracts", "safe-bash-command-op", "safe-bash-command-pandoc"];
  const options = resolveBrowserShellBuild(root, { alias: { "safe-bash-contracts/command": "/unowned/command.ts" }, external });
  const result = await build({
    ...options, entryPoints: undefined, splitting: false, sourcemap: false, inject: [],
    stdin: { contents: [
      'export { commandRuntimeIdentity } from "safe-bash-contracts/command";',
      'export * from "safe-bash-command-op";',
      'export * from "safe-bash-command-pandoc/lua-filters";',
    ].join("\n"), resolveDir: root },
  });
  expect(Object.keys(result.metafile!.inputs)).toEqual(["<stdin>"]);
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([
    { path: "safe-bash-contracts/command", kind: "import-statement", external: true },
    { path: "safe-bash-command-op", kind: "import-statement", external: true },
    { path: "safe-bash-command-pandoc/lua-filters", kind: "import-statement", external: true },
  ]);
});

it("retains package imports with a conditional runtime target for the installed consumer", async () => {
  const result = await build({
    ...resolveBrowserShellBuild(root, {
      imports: { "#engine": { types: "./dist/engine.d.ts", browser: "./dist/engine.js", default: null } },
    }),
    entryPoints: undefined,
    inject: [],
    stdin: { contents: 'export { value } from "#engine";', resolveDir: root, loader: "ts" },
    sourcemap: false,
  });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.filter(edge => edge.external).map(edge => edge.path)).toEqual(["#engine"]);
});

it("preserves public contract exports when the browser bundle externalizes their canonical runtime", async () => {
  const entry = readFileSync(new URL("../packages/safe-bash/src/core.browser.ts", import.meta.url), "utf8");
  const parsed = ts.createSourceFile("core.browser.ts", entry, ts.ScriptTarget.Latest, true);
  const localExports = new Map<string, string[]>();
  for (const statement of parsed.statements.filter(ts.isExportDeclaration)) {
    if (statement.isTypeOnly || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)
      || !statement.moduleSpecifier.text.startsWith("./")) continue;
    const specifier = statement.moduleSpecifier.text;
    const names = statement.exportClause && ts.isNamedExports(statement.exportClause)
      ? statement.exportClause.elements.filter(element => !element.isTypeOnly).map(element => element.name.text) : [];
    localExports.set(specifier, [...(localExports.get(specifier) ?? []), ...names]);
  }
  const coreNames = [...localExports.values()].flat();
  const publicContracts = {
    command: ["CommandArgumentIdentityError", "createCommandArguments", "getCommandArguments", "commandRuntimeIdentity", "CommandRegistry", "validateExitCode"],
    "command-requirements": ["evaluateCommandSupport", "assertCommandRequirements"],
    errors: ["isErrnoCode", "isFsError", "toFsError", "FsError"],
    filesystem: ["ACCESS_MODES"],
    io: ["InputByteBudget", "collectBytes", "readBytes", "toByteSource", "outputFailure", "createBytePipe", "writeText", "writeBytes", "pipeBytes", "collectText"],
    output: ["createOutputOperation"],
    plugin: ["composeMiddleware"],
  };
  const forwarding = Object.keys(publicContracts).map(name => `export * from "safe-bash-contracts/${name}";`).join("\n");
  const coreEntry = readFileSync(new URL("../packages/safe-bash/src/core.ts", import.meta.url), "utf8");
  const coreParsed = ts.createSourceFile("core.ts", coreEntry, ts.ScriptTarget.Latest, true);
  const contractExports = coreParsed.statements.filter(ts.isExportDeclaration).filter(statement =>
    statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      && statement.moduleSpecifier.text.startsWith("safe-bash-contracts/") && !statement.isTypeOnly)
    .map(statement => statement.getText(coreParsed)).join("\n");
  const modules = new Map([
    ...[...localExports].map(([specifier, names]) => [
      specifier, (specifier === "./core.js" ? forwarding + "\n" + contractExports + "\n" : "")
        + names.map(name => `export const ${name} = {};`).join("\n"),
    ] as [string, string]),
    ["safe-bash-contracts", forwarding + '\nexport const shellValueBytes = {};'],
    ...Object.entries(publicContracts).map(([subpath, names]) => [
      "safe-bash-contracts/" + subpath, names.map(name => `export const ${name} = {};`).join("\n"),
    ] as [string, string]),
  ]);
  const plugin = {
    name: "canonical-contract-fixture",
    setup(builder: import("esbuild").PluginBuild) {
      builder.onResolve({ filter: /.*/ }, args => {
        const filename = args.path;
        return modules.has(filename) || filename === "artifact" ? { path: filename, namespace: "fixture" } : undefined;
      });
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: modules.get(args.path)!, loader: "js" }));
    },
  } satisfies import("esbuild").Plugin;
  const artifact = await build({
    stdin: { contents: entry, loader: "ts", resolveDir: process.cwd() }, bundle: true, write: false,
    format: "esm", platform: "browser", plugins: [{
      name: "external-canonical-contracts",
      setup(builder) {
        builder.onResolve({ filter: /^safe-bash-contracts(?:\/|$)/ }, args => ({ path: args.path, external: true }));
      },
    }, plugin],
  });
  modules.set("artifact", artifact.outputFiles[0]!.text);
  const consumer = await build({
    stdin: { contents: 'import * as api from "artifact"; import * as canonical from "safe-bash-contracts"; export { api, canonical };' },
    bundle: true, write: false, format: "cjs", platform: "browser", plugins: [plugin],
  });
  const output = { exports: {} as { api: Record<string, unknown>; canonical: Record<string, unknown> } };
  new Function("module", consumer.outputFiles[0]!.text)(output);
  const names = Object.values(publicContracts).flat();
  expect(Object.keys(output.exports.api).sort()).toEqual([...names, ...coreNames].sort());
  for (const name of names) expect(output.exports.api[name]).toBe(output.exports.canonical[name]);
});

it("preserves xmllint factories when the XML browser adapter shares a chunk", async () => {
  const fixture = createFsFromVolume(Volume.fromJSON({
    "/browser/xml.ts": readFileSync(new URL("../packages/safe-bash/src/commands/xml/index.ts", import.meta.url), "utf8"),
    "/browser/core.ts": 'export { xmlCommands } from "./xml.ts";',
    "/internal.js": readFileSync(new URL("../packages/safe-bash/src/commands/internal.ts", import.meta.url), "utf8"),
  }));
  const result = await build({ entryPoints: { xml: "/browser/xml.ts", core: "/browser/core.ts" }, outdir: "/output", bundle: true, splitting: true, write: false, format: "esm",
    external: ["safe-bash-command-xmllint", "safe-bash-command-xq", "safe-bash-io-engine/internal"],
    plugins: [{ name: "xml-memory", setup(builder) {
      builder.onResolve({ filter: /^\// }, args => ({ path: args.path, namespace: "memory" }));
      builder.onResolve({ filter: /^\.\.?\//, namespace: "memory" }, args => ({ path: path.posix.resolve(args.resolveDir, args.path), namespace: "memory" }));
      builder.onLoad({ filter: /.*/, namespace: "memory" }, args => ({ contents: fixture.readFileSync(args.path, "utf8").toString(), loader: "ts", resolveDir: path.posix.dirname(args.path) }));
    } }],
  });
  const output = result.outputFiles.find(file => file.path === "/output/xml.js")!.text;
  for (const name of ["createXmllintCommand", "createXmllintCommands", "xmllintCommands"]) expect(output).toContain(name);
});

it("preserves Bun's document WASM file import through the portable shell build", async () => {
  const recipe = resolveBrowserShellBuild(root);
  const entry = recipe.entryPoints["document-converter/module.bun"];
  expect(entry).toBeDefined();
  const result = await build({
    ...recipe,
    entryPoints: {"document-converter/module.bun": entry},
    plugins: [{
      name: "packaged-document-wasm",
      setup(builder) {
        builder.onResolve({filter: /.*/}, args => ({path: args.path, namespace: "fixture"}));
        builder.onLoad({filter: /.*/, namespace: "fixture"}, args => args.path.endsWith(".wasm")
          ? {contents: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0), loader: "copy"}
          : {contents: readFileSync(new URL("../packages/document-converter-rust/src/module.bun.js", import.meta.url), "utf8"), loader: "js"});
      },
    }],
    logLevel: "silent",
  });
  const script = result.outputFiles!.find(file => file.path.endsWith("/module.bun.js"))!;
  expect(script.text).toContain('type: "file"');
  expect(script.text).toContain("Bun.file(");
  expect(Object.keys(result.metafile!.inputs).some(file => file.endsWith("/wasm.js"))).toBe(false);
  expect(result.outputFiles!.filter(file => file.path.endsWith(".wasm"))).toHaveLength(1);
});
