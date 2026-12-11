import path from "node:path";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { webcrypto, X509Certificate } from "node:crypto";
import { expect, it } from "vitest";
import {wasmVmFixture} from "./wasm-vm.fixture.js";
import { packageRoot, manifest, publishedEntry, publishedOptions, installedPackage } from "./safe-bash-published.fixture.js";

it("bundles public MCPFS with its installed filesystem and constructs it offline", async () => {
  const result = await build({ ...publishedOptions(),
    entryPoints: [publishedEntry(manifest.name, "./mcpfs")], format: "iife", globalName: "mcpfs" });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  const realm = { TextEncoder, TextDecoder, URL, Headers, AbortController, AbortSignal, structuredClone,
    fetch() { throw new Error("Construction must stay offline"); } };
  runInNewContext(result.outputFiles![0]!.text, realm);
  await runInNewContext(`
    const filesystem = mcpfs.createMcpFileSystem({servers: [{name: "docs", url: "https://example.com/mcp"}], fetch});
    mcpfs.mcpfsCommands();
    filesystem.destroy();
  `, realm);
});

it.each([false, true])("creates and parses OpenSSL certificates without ambient Buffer (minify=%s)", async minify => {
  const result = await build({ ...publishedOptions(), format: "iife", minify,
    stdin: { resolveDir: packageRoot, contents: `
      import { createOpensslCommand } from "@poe-platform/safe-bash/commands/openssl";
      import { createMemoryFuseFileSystem, readFuseFile } from "@poe-platform/safe-fs/core";
      globalThis.pending = (async () => {
        const fs = createMemoryFuseFileSystem();
        const command = createOpensslCommand();
        async function run(args) {
          let stdout = "", stderr = "";
          const result = await command.execute({command: "openssl", args, cwd: "/", env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
            stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
          if (result.exitCode !== 0) throw new Error(stderr);
          return stdout;
        }
        try {
          await run(["req", "-new", "-x509", "-nodes", "-newkey", "ec:prime256v1", "-keyout", "/key", "-subj", "/CN=portable.test", "-days", "3", "-out", "/cert"]);
          const subject = await run(["x509", "-in", "/cert", "-noout", "-subject"]);
          return {subject, pem: new TextDecoder().decode(await readFuseFile(fs, "/cert"))};
        } finally {await fs.destroy();}
      })();` } });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  const realm = { crypto: webcrypto, TextEncoder, TextDecoder, atob, btoa, Uint8Array, ArrayBuffer, DataView,
    AbortController, AbortSignal, structuredClone, setTimeout, clearTimeout, performance,
    pending: undefined as Promise<{ subject: string; pem: string }> | undefined };
  Object.defineProperty(realm, "Buffer", { get() { throw new Error("Ambient Buffer must not be read"); } });
  runInNewContext(result.outputFiles![0]!.text, realm);
  const value = await realm.pending!;
  expect(value.subject).toContain("portable.test");
  expect(value.pem).toContain("BEGIN CERTIFICATE");
  const certificate = new X509Certificate(value.pem);
  expect(certificate.verify(certificate.publicKey)).toBe(true);
  expect(Object.hasOwn(realm, "process")).toBe(false);
});

it("publishes portable routes and explicitly blocks native opt-ins", () => {
  for (const condition of ["browser", "workerd"]) {
    for (const [route, target] of Object.entries(manifest.exports) as [string, Record<string, unknown>][]) {
      if (route.includes("*") || target[condition] === null) continue;
      if (target[condition] !== undefined) expect(publishedEntry(manifest.name, route, condition)).toContain("/dist/");
    }
    for (const name of ["tesseract", "ocrmypdf"]) {
      const pkg = JSON.parse(readFileSync(path.join(installedPackage("safe-bash-command-" + name), "package.json"), "utf8"));
      expect(pkg.exports["."][condition]).toBeNull();
    }
  }
});

it.each([
  ["./commands/graphviz", ["createGraphvizCommands", "graphvizCommands", "createDotCommand", "createNeatoCommand", "createSvgoCommand", "parseDot"]],
  ["./commands/audio", ["createAudioCommands", "createFfprobeCommand", "createSoxCommand", "createSoxiCommand"]],
  ["./audio-ast", ["parseAudio", "encodeWav", "decodePcm"]],
  ["./ts-ast", ["parseCode", "findMatches", "matchPattern"]],
  ["./ast-grep", ["astGrepCommands", "createAstGrepCommand", "createAstGrepCommands"]],
] as const)("preserves the public %s export surface", async (route, names) => {
  const result = await build({ ...publishedOptions(), entryPoints: [publishedEntry(manifest.name, route)] });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.exports)).toEqual(expect.arrayContaining(names));
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports).filter(entry => entry.external)).toEqual([]);
});

it("shares canonical command factories across public root, core, and subpaths", async () => {
  const names = ["enable", "ls", "trash", "basenc"];
  const result = await build({ ...publishedOptions(), format: "cjs", stdin: { resolveDir: packageRoot, contents: `
    import * as api from "@poe-platform/safe-bash";
    import * as core from "@poe-platform/safe-bash/core";
    ${names.map(name => `import * as ${name} from "safe-bash-command-${name}";
      import * as ${name}Entry from "@poe-platform/safe-bash/commands/${name}";`).join("\n")}
    export const identities = [${names.map(name => {
      const title = name[0]!.toUpperCase() + name.slice(1);
      return ["api", "core", `${name}Entry`].map(entry => `
        ${entry}.create${title}Command === ${name}.create${title}Command &&
        ${entry}.create${title}Commands === ${name}.create${title}Commands &&
        ${entry}.${name}Commands === ${name}.${name}Commands`).join(" && ");
    }).join(",")}];
    export const commands = [api.createEnableCommand().name, api.createLsCommand().name, api.createTrashCommand().name, api.createBasencCommand().name];
    export const families = [api.createEnableCommands(), api.createLsCommands(), api.createTrashCommands(), api.createBasencCommands()].map(commands => commands.map(command => command.name));
    export const plugins = [api.trashCommands().name, api.basencCommands().name];
    export const standard = api.createStandardCommands().map(command => command.name);
  ` } });
  const module = {exports: {} as {identities: boolean[]; commands: string[]; families: string[][]; plugins: string[]; standard: string[]}};
  runInNewContext(result.outputFiles![0]!.text, { module, TextEncoder, TextDecoder, Uint8Array, AbortController, AbortSignal, atob, setTimeout, clearTimeout, structuredClone, performance, crypto: webcrypto, URL, Headers, Request, Response, FormData, Blob, ReadableStream, WritableStream, TransformStream });
  expect(module.exports.identities).toEqual(names.map(() => true));
  expect(module.exports.commands).toEqual(["enable", "ls", "trash-put", "basenc"]);
  expect(module.exports.families).toEqual([["enable"], ["ls"], ["trash-put", "trash-list", "trash-restore"], ["basenc"]]);
  expect(module.exports.plugins).toEqual(["trash-commands", "basenc-commands"]);
  expect(module.exports.standard.filter(name => name === "ls")).toHaveLength(1);
  expect(module.exports.standard).not.toContain("basenc");
});

it("runs public portable Lua filters without Node globals or builtins", async () => {
  const wasm = wasmVmFixture();
  const options = publishedOptions("workerd");
  const result = await build({ ...options, plugins: [...options.plugins!, wasm.plugin], format: "iife", stdin: { resolveDir: packageRoot, contents: `
    import { createLuaFilterCapability } from "@poe-platform/safe-bash/commands/pandoc";
    const filter = createLuaFilterCapability(async () => new TextEncoder().encode('function Str(el) el.text = string.upper(el.text); return el end'));
    globalThis.pending = filter.apply({metadata: {}, resources: [], blocks: [{t:"Para",c:[{t:"Str",c:"portable"}]}]}, {kind:"lua",path:"upper.lua"}, {to:"plain", checkpoint(){}, charge(){}, bound(){}, async cooperate(){}}).then(document => {globalThis.result = document.blocks[0].c[0].c;});` } });
  const realm = { TextEncoder, TextDecoder, Uint8Array, AbortController, AbortSignal, atob, setTimeout, clearTimeout, wasmModules: wasm.wasmModules, result: undefined, pending: undefined };
  runInNewContext(result.outputFiles![0]!.text, realm, { contextCodeGeneration: { strings: false, wasm: false } });
  await realm.pending;
  expect(realm.result).toBe("PORTABLE");
});

it("initializes a public Ssconvert factory also referenced by a lazy installed import", async () => {
  const result = await build({ ...publishedOptions(), format: "cjs", stdin: { resolveDir: packageRoot, contents: `
    import {createSsconvertCommand} from "@poe-platform/safe-bash/commands/ssconvert";
    export const command = createSsconvertCommand().name;
    export const load = () => import("safe-bash-command-ssconvert").then(api => api.createSsconvertCommand === createSsconvertCommand);` } });
  const module = { exports: {} as { command: string; load(): Promise<boolean> } };
  runInNewContext(result.outputFiles![0]!.text, { module, TextEncoder, TextDecoder, AbortController, AbortSignal, atob });
  expect(module.exports.command).toBe("ssconvert");
  expect(await module.exports.load()).toBe(true);
});

it("preserves spreadsheet SDK exports and canonical classes through the public adapter", async () => {
  const result = await build({ ...publishedOptions(), entryPoints: [publishedEntry(manifest.name, "./commands/ssconvert")] });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.exports)).toEqual(expect.arrayContaining(["chartDataTypes", "createFormattingCapability", "sheetObjects", "sylkGrammar"]));
  const consumer = await build({ ...publishedOptions(), format: "cjs", stdin: { resolveDir: packageRoot, contents: `
    import { SsconvertError, createFormattingCapability } from "@poe-platform/safe-bash/commands/ssconvert";
    import { SsconvertError as canonicalError } from "@poe-code/spreadsheet-ast/errors";
    import { createFormattingCapability as canonicalFormatting } from "@poe-code/spreadsheet-engine/formatting";
    export { SsconvertError, canonicalError, createFormattingCapability, canonicalFormatting };` } });
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(consumer.outputFiles![0]!.text, { module, TextEncoder, TextDecoder, AbortController, AbortSignal, atob });
  expect(module.exports.SsconvertError).toBe(module.exports.canonicalError);
  expect(module.exports.createFormattingCapability).toBe(module.exports.canonicalFormatting);
});

it("retains the host environment warning in the actual portable Shell", async () => {
  const result = await build({ ...publishedOptions(), format: "cjs", stdin: { resolveDir: packageRoot, contents: `
    import {Shell} from "@poe-platform/safe-bash/shell";
    import {createMemoryFuseFileSystem} from "@poe-platform/safe-fs/core";
    export const create = env => new Shell({fs: createMemoryFuseFileSystem(), env});` } });
  const env = { TOKEN: "synthetic" }, warnings: string[] = [];
  const module = { exports: {} as { create(env: Record<string, string>): {dispose(): Promise<void>} } };
  runInNewContext(result.outputFiles![0]!.text, { module, process: { env }, console: { warn: (message: string) => warnings.push(message) }, TextEncoder, TextDecoder, AbortController, AbortSignal, structuredClone, setTimeout, clearTimeout, performance });
  for (const value of [env, env, {...env}]) await module.exports.create(value).dispose();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("secret bindings");
});

it.each(["git", "sips"])("keeps Node implementations out of public portable %s", async command => {
  const result = await build({ ...publishedOptions(), entryPoints: [publishedEntry(manifest.name, "./commands/" + command)] });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports).filter(entry => entry.external)).toEqual([]);
  expect(Object.keys(result.metafile!.inputs).filter(input => input.includes("node-host") || input.includes("node-worker"))).toEqual([]);
});

it.each([["cmp", "createCmpCommand"], ["truncate", "createTruncateCommand"]])("tree-shakes unselected public %s factories", async (command, factory) => {
  const unused = await build({ ...publishedOptions(), minify: true, stdin: { resolveDir: packageRoot,
    contents: `import {${factory}} from "@poe-platform/safe-bash/commands/${command}"; export const marker = true;` } });
  expect(unused.outputFiles![0]!.contents.length).toBeLessThan(100);
  const selected = await build({ ...publishedOptions(), stdin: { resolveDir: packageRoot,
    contents: `export {${factory}} from "@poe-platform/safe-bash/commands/${command}";` } });
  expect(Object.values(selected.metafile!.outputs).flatMap(output => output.exports)).toEqual([factory]);
});

// Dependency manifests and their installed graph replace the old requirement
// for one private, dependency-free file per source workspace.
it.each([
  "graphviz-ast", "audio-ast", "ts-ast", "safe-bash-graphviz-engine",
  "safe-bash-command-dot", "safe-bash-command-neato", "safe-bash-command-svgo",
  "safe-bash-command-audio", "safe-bash-command-ffprobe", "safe-bash-command-sox",
  "safe-bash-command-soxi", "safe-bash-command-ast-grep", "safe-bash-command-rgrep",
])("ships the installed published closure of %s", async name => {
  const specifier = Object.keys({...manifest.devDependencies, ...manifest.dependencies}).find(key => key.split("/").at(-1) === name) ?? "@poe-code/" + name;
  const pkg = JSON.parse(readFileSync(path.join(installedPackage(specifier), "package.json"), "utf8"));
  expect(pkg.private).not.toBe(true);
  const owner = specifier === "@poe-code/graphviz-ast"
    ? JSON.parse(readFileSync(path.join(installedPackage("safe-bash-graphviz-engine"), "package.json"), "utf8")) : manifest;
  expect((owner.dependencies?.[specifier] ?? owner.devDependencies[specifier])).toContain(pkg.version);
  const result = await build({ ...publishedOptions("workerd"), entryPoints: [publishedEntry(specifier, ".", "workerd")] });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports).filter(entry => entry.external)).toEqual([]);
  expect(Object.keys(result.metafile!.inputs).filter(input => input.includes("/src/") && !input.includes("node_modules/"))).toEqual([]);
});

it("keeps SQLite out of the public stateless LLM graph", async () => {
  const result = await build({ ...publishedOptions(), entryPoints: [publishedEntry(manifest.name, "./commands/llm")] });
  expect(Object.keys(result.metafile!.inputs).filter(input => input.includes("sqlite"))).toEqual([]);
});

it("selects browser bytes and workerd modules from the installed document converter", async () => {
  for (const condition of ["browser", "workerd"]) {
    const result = await build({ ...publishedOptions(condition), entryPoints: [publishedEntry("@poe-code/document-converter-rust", ".", condition)] });
    expect(result.outputFiles!.some(file => file.path.endsWith(".wasm"))).toBe(condition === "workerd");
    const inputs = Object.keys(result.metafile!.inputs);
    if (condition === "workerd") expect(inputs.some(input => input.endsWith("/wasm.js"))).toBe(false);
  }
});
