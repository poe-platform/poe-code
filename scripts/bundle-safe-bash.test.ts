import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext, Script } from "node:vm";
import { readFile } from "node:fs/promises";
import { build, context, type BuildContext, type BuildResult } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import { packageRoot, manifest, publishedEntry, publishedOptions } from "./safe-bash-published.fixture.js";

import { browserMedia } from "./fixtures/safe-packages-browser-media.js";
import { selectConditionalTarget } from "./package-export-target.mjs";


const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Build shared artifacts once per test-file run; each probe gets a fresh VM.
let portableBuild: BuildResult;
const wasmAssets: { bytes: Uint8Array; module: WebAssembly.Module }[] = [];

it("publishes the op entry and its complete installed compression graph", async () => {
  expect(publishedEntry(manifest.name, "./commands/op", "workerd")).toContain("/dist/");
  const result = portableBuild;
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports).filter(edge => edge.external)).toEqual([]);
  expect(Object.keys(result.metafile!.inputs).some(name => name.includes("compression"))).toBe(true);
});

it("exposes the complete default shell under browser conditions without Node builtins", async () => {
  const manifest = JSON.parse(await readFile(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  expect(manifest.exports["./browser"]).toBeUndefined();
  expect(manifest.exports["./portable"]).toBeUndefined();
  expect(manifest.exports["."].browser).toBe("./dist/core.browser.js");
  expect(manifest.exports["."].types.browser).toBe("./dist/core.d.ts");
  const result = portableBuild;
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.filter(item => item.external)).toEqual([]);
  expect(Object.values(result.metafile!.outputs).some(output => output.exports.includes("Shell"))).toBe(true);
});

it("provides every declared browser and workerd output", () => {
  for (const condition of ["browser", "workerd"]) for (const [route, target] of Object.entries(manifest.exports)) {
    const selected = selectConditionalTarget(target, new Set([condition, "browser", "import", "default"]));
    if (typeof selected === "string" && !route.includes("*")) expect(publishedEntry(manifest.name, route, condition)).toContain("/dist/");
  }
});

it("loads enable command factories through the public browser export", async () => {
  const compiled = await bundlePublicConsumer(`
    import { createEnableCommand, createEnableCommands, enableCommands } from "@poe-platform/safe-bash/commands/enable";
    export const names = [createEnableCommand().name, ...createEnableCommands().map(command => command.name), enableCommands().name];
  `);
  const sandbox = createConsumerContext({
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask, crypto: globalThis.crypto, performance,
    FormData, Blob, Response,
  });
  const consumer = runInContext(`(function(){ const module = { exports: {} }; ${compiled}; return module.exports; })()`, sandbox);
  expect(consumer.names).toEqual(["enable", "enable", "enable"]);
});

it("exposes portable command plugins and media factories to browser consumers", async () => {
  for (const name of [
    "ffmpegCommands", "htmlqCommands", "csvcutCommands", "csvgrepCommands",
    "pdfinfoCommands", "pdftotextCommands", "pdfimagesCommands", "pdftoppmCommands",
    "pdftkCommands", "qpdfCommands", "sipsCommands", "imagemagickCommands",
    "exiftoolCommands", "sofficeCommands", "unrtfCommands", "wkhtmltopdfCommands",
    "mmdcCommands", "diff3Commands", "fmtCommands", "foldCommands", "ssconvertCommands",
    "createFfmpegCommand", "createFfprobeCommand", "createSsconvertCommand",
    "createS3HttpTransport",
  ] as const) expect(typeof browser[name], name).toBe("function");

  const shell = new browser.Shell({ fs: filesystem.createMemoryFuseFileSystem() })
    .use(browser.ffmpegCommands())
    .use(browser.htmlqCommands())
    .use(browser.csvcutCommands())
    .use(browser.imagemagickCommands())
    .use(browser.sipsCommands({ replace: true }))
    .use(browser.ssconvertCommands({ codecs: [], environment: { env: {}, locale: "C", timezone: "UTC" },
        limits: { inputBytes: 1024, outputBytes: 1024, cells: 100, sheets: 1, operations: 1000 } }));
  try {
    expect(await shell.exec("ffprobe -version")).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("ffprobe version"), stderr: "" });
    expect(await shell.exec("htmlq --text p", { stdin: "<p>portable</p>" })).toMatchObject({ exitCode: 0, stdout: "portable\n", stderr: "" });
    expect(await shell.exec("csvcut -c2", { stdin: "a,b\nx,y\n" })).toMatchObject({ exitCode: 0, stdout: "b\ny\n", stderr: "" });
    expect(await shell.exec("magick -size 2x3 xc:red /image.png")).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await shell.exec("sips -z 4 5 /image.png; sips -1 -g pixelWidth -g pixelHeight /image.png")).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("/image.png|pixelWidth: 5|pixelHeight: 4|"), stderr: "" });
    expect(await shell.exec("ssconvert --version")).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("ssconvert version"), stderr: "" });
  } finally { await shell.dispose(); }
});

it("shares the browser runtime through the public core subpath", () => {
  expect(coreIdentity).toBe(true);
});

it("preserves predicate and mapfile arithmetic behavior in the portable root", async () => {
  const shell = new browser.Shell({ fs: filesystem.createMemoryFuseFileSystem() }).use(browser.agentCommands());
  try {
    expect(await shell.exec('[ ! -z = ]; echo $?; test "é" "<" "ê"; echo $?')).toMatchObject({
      exitCode: 0, stdout: "0\n0\n", stderr: "",
    });
    expect(await shell.exec('printf "42" | { mapfile -t arr; side=0; x="(side += 1) + arr[0]"; (( c = x )); echo "$side:$c"; }')).toMatchObject({
      exitCode: 0, stdout: "1:43\n", stderr: "",
    });
  } finally { await shell.dispose(); }
});

let consumerBuild: BuildContext;
let consumerSource = "";
let publicEntries: Record<string, unknown> | undefined;
let browserRuntime: Script;

function createConsumerContext(globals: Record<string, unknown>) {
  const sandbox = createContext({ structuredClone, URL, atob, btoa, performance, setTimeout, clearTimeout, crypto: globalThis.crypto, wasmModules: wasmAssets.map(asset => asset.module), ...globals });
  const { publicEntries: entries } = browserRuntime.runInContext(sandbox) as { publicEntries: Record<string, unknown> };
  sandbox.require = (name: string) => {
    if (Object.hasOwn(entries, name)) return entries[name];
    throw new Error(`Unexpected browser consumer import: ${name}`);
  };
  return sandbox;
}

beforeAll(async () => {
  const options = publishedOptions("workerd");
  consumerBuild = await context({ ...options, format: "cjs", minifyWhitespace: true,
    define: { "import.meta.url": JSON.stringify("https://portable.invalid/bundle.js") },
    entryPoints: ["public-consumer"],
    plugins: [{ name: "consumer-vm", setup(builder) {
      builder.onLoad({ filter: /\.wasm$/ }, async args => {
        const bytes = new Uint8Array(await readFile(args.path));
        const module = await WebAssembly.compile(bytes);
        const index = wasmAssets.push({bytes, module}) - 1;
        return { contents: `export default globalThis.wasmModules[${index}];`, loader: "js" };
      });
      builder.onResolve({ filter: /^public-consumer$/ }, () => ({path: "public-consumer", namespace: "consumer"}));
      builder.onLoad({ filter: /.*/, namespace: "consumer" }, () => ({contents: consumerSource, resolveDir: packageRoot}));
      builder.onResolve({ filter: /^@poe-platform\/(?:safe-bash|safe-fs\/core)(?:\/.*)?$/ }, args =>
        publicEntries && Object.hasOwn(publicEntries, args.path) ? {path: args.path, external: true} : undefined);
    } }, ...options.plugins!],
  });
});

afterAll(async () => { await consumerBuild?.dispose(); });

async function bundlePublicConsumer(contents: string) {
  consumerSource = contents;
  const result = await consumerBuild.rebuild();
  return result.outputFiles![0]!.text;
}

let browserProbeBundle: string;

function createBrowserProbes(): typeof import("./fixtures/safe-packages-browser-probes.mjs") {
  const sandbox = createConsumerContext({
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask, crypto: globalThis.crypto, performance,
    URL, FormData, Blob, Response, btoa, atob,
  });
  return runInContext(`(function(){ const module = { exports: {} }; ${browserProbeBundle}; return module.exports; })()`, sandbox);
}

const commandFactories = [["node", "nodeCommands"], ["node", "createNodeCommands"], ["node", "createNodeCommand"], ["xml", "createXmlCommands"], ["yq", "createYqCommands"], ["network", "createNetworkCommands"], ["llm", "createLlmCommands"], ["llm", "llmCommands"], ["llm", "createOpenAiProvider"], ["llm", "createElevenLabsProvider"], ["csplit", "createCsplitCommands"], ["pr", "createPrCommands"], ["tsort", "createTsortCommands"], ["factor", "createFactorCommands"], ["getopt", "createGetoptCommands"], ["hexdump", "createHexdumpCommands"], ["iconv", "createIconvCommands"], ["line-endings", "createDos2unixCommand"], ["line-endings", "createUnix2dosCommand"], ["line-endings", "createLineEndingCommands"], ["line-endings", "lineEndingCommands"], ["mdq", "createMdqCommand"], ["mdq", "createMdqCommands"], ["mdq", "mdqCommands"], ["mdq", "mdq"]];
let factoryIdentity: boolean[];
let coreIdentity: boolean;

it.each(commandFactories.map(([command, factory], index) => [command, factory, index] as const))("shares the public %s command factory across portable root and subpath entries", async (command, _factory, index) => {
  const manifest = JSON.parse(await readFile(path.join(root, "packages/safe-bash/package.json"), "utf8"));
  expect(publishedEntry(manifest.name, `./commands/${command}`, "workerd")).toBe(publishedEntry(manifest.name, `./commands/${command}`, "browser"));
  expect(publishedEntry(manifest.name, `./commands/${command}`)).toContain("/dist/");
  expect(factoryIdentity[index]).toBe(true);
});

it("shares disown state across default, public, and optional-host browser jobs", async () => {
  const compiled = await bundlePublicConsumer(`
    import { Shell } from "@poe-platform/safe-bash";
    import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
    import { jobsExtension } from "@poe-platform/safe-bash/jobs";
    import { jobsExtension as hostJobsExtension } from "@poe-platform/safe-bash/optional-host";
    export const sameJobsExtension = jobsExtension === hostJobsExtension;
    export async function run() {
      const results = [];
      for (const createJobs of [undefined, jobsExtension, hostJobsExtension]) {
        let release;
        const held = new Promise(resolve => { release = resolve; });
        const shell = new Shell({
          fs: createMemoryFuseFileSystem(), backgroundJobs: true,
          ...(createJobs ? { extensions: [createJobs()] } : {}),
        });
        shell.register({ name: "hold", async execute() { await held; return { exitCode: 0 }; } });
        shell.register({ name: "release", execute() { release(); return { exitCode: 0 }; } });
        try { results.push(await shell.exec("hold & disown %1; jobs -p; release; wait")); }
        finally { release(); await shell.dispose(); }
      }
      return results;
    }
  `);
  const sandbox = createConsumerContext({
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask, crypto: globalThis.crypto, performance,
  });
  const consumer = runInContext(`(function(){ const module = { exports: {} }; ${compiled}; return module.exports; })()`, sandbox);
  expect(consumer.sameJobsExtension).toBe(true);
  expect(await consumer.run()).toMatchObject([
    { exitCode: 0, stdout: "", stderr: "" },
    { exitCode: 0, stdout: "", stderr: "" },
    { exitCode: 0, stdout: "", stderr: "" },
  ]);
});

it.each(["nodeCommands", "safeJsCommands"])("registers only sandboxed node through the portable %s API", async factory => {
  const result = await createBrowserProbes().runNode(factory);
  expect(result.shared).toBe(true);
  expect(result.callbacks).toEqual([{ error: null, text: "virtual" }]);
  expect(result.names).toEqual(["node"]);
  expect(result.result).toMatchObject({ exitCode: 0, stdout: "3\n", stderr: "" });
  expect(result.missing).toMatchObject({ exitCode: 127, stdout: "" });
  expect(result.sources).toEqual([expect.stringContaining("console.log((\n1 + 2\n));")]);
  expect(result.imports).toEqual([{ names: expect.arrayContaining(["fs/promises", "node:fs/promises"]), aliases: true }]);
});

it("runs injected llm providers and binary pipelines through the browser command subpath", async () => {
  const { result, requests } = await createBrowserProbes().runInjectedLlm();
  expect(result).toMatchObject({ exitCode: 0, stdout: "/wCA\n", stderr: "" });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ model: "describe", prompt: "caption", attachments: [{ mimeType: "image/png" }] });
  expect(requests[1]).toMatchObject({ model: "voice", prompt: "a fox\n" });
});

it("runs both reference llm transports without a Node runtime in a browser consumer", async () => {
  const result = await createBrowserProbes().runReferenceLlm();
  expect(result.audio).toMatchObject({ exitCode: 0, stdout: "/wCA\n", stderr: "" });
  expect(result.image).toMatchObject({ exitCode: 0, stdout: "iVBORw==\n", stderr: "" });
  expect(result.requests).toEqual([
    "https://api.openai.com/v1/chat/completions",
    "https://api.elevenlabs.io/v1/text-to-speech/speaker?output_format=mp3_44100_128",
    "https://api.openai.com/v1/images/edits",
  ]);
  expect(result.disposed).toBe(3);
  expect(result.temperature).toBe(0.7);
});

let mixedConsumer: typeof import("./fixtures/safe-packages-mixed-entry-runtime.mjs");


it("runs nested env/xargs through the public default browser entry", async () => {
  const publicConsumer = mixedConsumer;
  for (const options of [{}, { regexExecutor: publicConsumer.defaultEntry.createBoundedRegexProvider() }]) {
    const { results, failures } = await publicConsumer.runNestedCommands(publicConsumer.defaultEntry, options);
    for (const result of results) {
      expect(result, `${result.script}; internal errors: ${failures.join(", ")}`).toMatchObject({
        exitCode: 0, stdout: "2\n", stderr: "",
      });
    }
    expect(failures).toEqual([]);
  }
  const entry = publicConsumer.defaultEntry;
  const argumentsFromBrowser = entry.createCommandArguments(["nested"]);
  expect(entry.getCommandArguments({ args: argumentsFromBrowser.args, argumentValues: argumentsFromBrowser })).toBe(argumentsFromBrowser);
  expect(() => entry.getCommandArguments({ args: argumentsFromBrowser.args, argumentValues: { ...argumentsFromBrowser } })).toThrow("Expected owned command arguments");
  expect(() => entry.getCommandArguments({ args: [...argumentsFromBrowser.args], argumentValues: argumentsFromBrowser })).toThrow(entry.CommandArgumentIdentityError);
  const bytesFromBrowser = argumentsFromBrowser.withValues([new Uint8Array([255, 0])]);
  expect(Array.from(entry.createCommandArguments(bytesFromBrowser.values).bytes(0))).toEqual([255, 0]);
});

it.each(["verifyTruncateCommands", "verifyCsplitCommands", "verifyPrCommands", "verifyTsortCommands", "verifyFactorCommands", "verifyGetoptCommands", "verifyHexdumpCommands", "verifyMdqCommands"] as const)("executes %s through the public default browser entry", async verify => {
  await mixedConsumer[verify](mixedConsumer.defaultEntry);
});





it("shares MDQ runtime exports between the public root and command subpath", async () => {
  const names = ["MdqError", "parseMdqArguments", "mdq", "mdqCommand", "createMdqCommand", "createMdqCommands", "mdqCommands"];
  const compiled = await bundlePublicConsumer(`
    import * as root from "@poe-platform/safe-bash";
    import * as leaf from "@poe-platform/safe-bash/commands/mdq";
    export const identity = [${names.map(name => `root.${name} === leaf.${name}`).join(",")}];
  `);
  const sandbox = createConsumerContext({ TextEncoder, TextDecoder, Uint8Array, AbortController, AbortSignal });
  const value = runInContext(`(function(){const module={exports:{}};${compiled};return module.exports;})()`, sandbox);
  expect(value.identity).toEqual(names.map(() => true));
});

it("bundles the public op plugin with browser crypto and no Node implementation", async () => {
  const result = await build({ ...publishedOptions(), entryPoints: [publishedEntry(manifest.name, "./commands/op")] });
  expect(Object.keys(result.metafile!.inputs).some(input => input.endsWith("crypto-node.js") || input.endsWith("node-host.js"))).toBe(false);
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports).filter(edge => edge.external)).toEqual([]);
});

it("builds the actual portable output with installed dependencies and no sibling sources", () => {
  const inputs = Object.keys(portableBuild.metafile!.inputs);
  expect(inputs.some(input => input.includes("dist/core"))).toBe(true);
  expect(inputs.filter(input => input.includes("../safe-") || input.includes("/src/") && !input.includes("node_modules/"))).toEqual([]);
  expect(Object.values(portableBuild.metafile!.outputs).flatMap(output => output.imports).filter(edge => edge.external)).toEqual([]);
});

it("uses one installed contract owner across the public browser graph", () => {
  const contracts = Object.keys(portableBuild.metafile!.inputs).filter(input => input.includes("safe-bash-contracts/"));
  expect(contracts.length).toBeGreaterThan(0);
  expect(new Set(contracts.map(input => input.split("safe-bash-contracts/")[0])).size).toBe(1);
});

it("bundles the complete portable preset with one owned-argument identity", async () => {
  expect(browser.posixPath).toBe(filesystem.posixPath);
  expect(browser.posixPath.join("/a", "..", "b")).toBe("/b");
  const names = browser.createAgentCommands().map(command => command.name).sort();
  expect(names).toEqual(mixedConsumer.expectedAgentCommandNames);
  const commands = new browser.CommandRegistry();
  const plugin = browser.agentCommands({ regexExecutor: browser.createBoundedRegexProvider() });
  try {
    await plugin.setup({ commands, use() {}, registerFileSystem() {} });
    expect(commands.list().map(command => command.name).sort()).toEqual(names);
  } finally { await plugin.dispose?.(); }
  const fs = filesystem.createMemoryFuseFileSystem();
  const shell = new browser.Shell({ fs }).use(
    browser.agentCommands(),
  );
  try {
    for (const script of ["env jq -nc '1+1'", "printf '\"1+1\"' | xargs jq -nc"]) {
      const result = await shell.exec(script);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toBe("2\n");
      expect(result.stderr).toBe("");
    }
    for (const [script, expected] of [
      ["printf abc | sha256sum", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\u0020\u0020-\n"],
      ["printf abc | gzip | zcat", "abc"],
      ["printf abc > /note; tar -czf /notes.tgz note; rm /note; tar -xzf /notes.tgz; cat /note", "abc"],
      ["timeout 1 true", ""],
      ["expr abc : 'a.*'", "3\n"],
    ]) {
      const result = await shell.exec(script!);
      expect(result, script).toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
    }
    const temporary = await shell.exec("mktemp /temporary.XXXXXX");
    expect(temporary).toMatchObject({ exitCode: 0, stderr: "" });
    expect(temporary.stdout).toMatch(/^\/temporary\.[A-Za-z0-9]{6}\n$/u);
    expect(((await filesystem.statFusePath(fs, temporary.stdout.trim())).mode ?? 0) & 0o777).toBe(0o600);
  } finally { await shell.dispose(); }
});

type BrowserShell = typeof import("../packages/safe-bash/src/core.js");
type CoreFs = typeof import("@poe-platform/safe-fs/core");
let browser: BrowserShell;
let filesystem: CoreFs;
let browserConsumerSource: string;
let byteOperationsSource: string;
let networkArchiveSource: string;



beforeAll(async () => {
  portableBuild = await build({ ...publishedOptions("workerd"), entryPoints: [publishedEntry(manifest.name, ".", "workerd")] });
});



beforeAll(async () => {
  const routes = [...new Set(["core", "jobs", "optional-host", "commands/node", ...commandFactories.map(([command]) => `commands/${command}`)])];
  browserConsumerSource = await bundlePublicConsumer(`
    export * as canonical from "@poe-platform/safe-fs/core";
    export * from "@poe-platform/safe-bash";
    export * from "@poe-platform/safe-bash/commands/llm/collections";
    export { trapExtension as PortableTrapExtension } from "@poe-platform/safe-bash/trap";
    import * as canonical from "@poe-platform/safe-fs/core";
    import * as root from "@poe-platform/safe-bash";
    import * as core from "@poe-platform/safe-bash/core";
    export const coreIdentity = Object.keys(core).every(name => root[name] === core[name]);
    ${routes.map((route, index) => `import * as entry${index} from "@poe-platform/safe-bash/${route}";`).join("\n")}
    export const publicEntries = {
      "@poe-platform/safe-bash": root,
      "@poe-platform/safe-fs/core": canonical,
      ${routes.map((route, index) => `"@poe-platform/safe-bash/${route}": entry${index}`).join(",")}
    };
    ${commandFactories.map(([command, factory], index) => `
      import { ${factory} as root${index} } from "@poe-platform/safe-bash";
      import { ${factory} as leaf${index} } from "@poe-platform/safe-bash/commands/${command}";
    `).join("\n")}
    export const factoryIdentity = [${commandFactories.map((_, index) => `root${index} === leaf${index}`).join(",")}];
  `);
  // Select the shell and registry for native Worker execution; the aggregate
  // root graph above includes optional engines unrelated to these byte cases.
  byteOperationsSource = await bundlePublicConsumer(`
    export * as canonical from "@poe-platform/safe-fs/core";
    export { Shell } from "@poe-platform/safe-bash/shell";
    export { baseAgentCommands } from "@poe-platform/safe-bash/registry";
    export { archiveCommands } from "@poe-platform/safe-bash/commands/archive";
    export { createCurlCommand, createWgetCommand, networkCommands, createFetchTransport } from "@poe-platform/safe-bash/commands/network";
    export { trapExtension as PortableTrapExtension } from "@poe-platform/safe-bash/trap";
    ${["sed", "awk", "jq", "diff", "tar", "zip", "date", "printenv", "du"].map(name => `export { create${name[0].toUpperCase() + name.slice(1)}Command as leaf_${name} } from "@poe-platform/safe-bash/commands/${name}";`).join("\n")}
  `);
  networkArchiveSource = await bundlePublicConsumer(`
    export * as canonical from "@poe-platform/safe-fs/core";
    export { Shell } from "@poe-platform/safe-bash/shell";
    export { archiveCommands } from "@poe-platform/safe-bash/commands/archive";
    export { createCurlCommand, createWgetCommand, networkCommands, createFetchTransport } from "@poe-platform/safe-bash/commands/network";
  `);
});

beforeAll(() => {
  const sandbox = createContext({
    ...browserMedia, TextEncoder, TextDecoder, Error, TypeError, Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream, DecompressionStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask, crypto: globalThis.crypto, performance,
    URL, FormData, Blob, Response, btoa, atob, structuredClone, wasmModules: wasmAssets.map(asset => asset.module),
  });
  expect(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof setImmediate", sandbox)).toBe("undefined:undefined:undefined");
  browserRuntime = new Script(`(function(){ const module = { exports: {} }; ${browserConsumerSource}; return module.exports; })()`);
  browser = browserRuntime.runInContext(sandbox) as BrowserShell;
  filesystem = (browser as BrowserShell & {canonical: CoreFs}).canonical;
  sandbox.browser = browser;
  factoryIdentity = (browser as BrowserShell & { factoryIdentity: boolean[] }).factoryIdentity;
  coreIdentity = (browser as BrowserShell & { coreIdentity: boolean }).coreIdentity;
  publicEntries = (browser as BrowserShell & { publicEntries: Record<string, unknown> }).publicEntries;
  expect(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof setImmediate + ':' + typeof require", sandbox)).toBe("undefined:undefined:undefined:undefined");
});

beforeAll(async () => {
  browserProbeBundle = await bundlePublicConsumer(await readFile(path.join(root, "scripts/fixtures/safe-packages-browser-probes.mjs"), "utf8"));
});

beforeAll(async () => {
  const consumer = await bundlePublicConsumer(await readFile(path.join(root, "scripts/fixtures/safe-packages-mixed-entry-runtime.mjs"), "utf8"));
  const sandbox = createConsumerContext({
    ...browserMedia, TextEncoder, TextDecoder, Error, TypeError, Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask, crypto: globalThis.crypto, performance,
  });
  mixedConsumer = runInContext(`(function(){ const module = { exports: {} }; ${consumer}; return module.exports; })()`, sandbox);
});

it("runs filesystem pipelines with canonical identity and injected mounts", async () => {
  expect(browser.FsError).toBe(filesystem.FsError);
  const source = filesystem.createMemoryFuseFileSystem();
  const memory = filesystem.createMemoryFuseFileSystem();
  await filesystem.writeFuseFile(source, "/note", new TextEncoder().encode("hello\n"));
  const fs = filesystem.createMountFuseFileSystem([
    { path: "/", core: filesystem.createMemoryFuseFileSystem(), readOnly: false },
    { path: "/input", core: source, readOnly: true },
    { path: "/memory", core: memory, readOnly: false }
  ]);
  const shell = new browser.Shell({ fs }).use(browser.agentCommands());
  try {
    expect(browser.createAgentCommands().map(command => command.name).sort()).toEqual(expect.arrayContaining([
      "[", "basename", "cat", "cp", "cut", "dirname", "echo", "false", "head", "ln", "ls", "mkdir", "mv", "printf",
      "pwd", "readlink", "realpath", "rm", "rmdir", "sort", "tail", "tee", "test", "touch", "tr", "true", "uniq", "wc",
    ]));
    expect((await shell.exec("cat /input/note | tr a-z A-Z")).stdout).toBe("HELLO\n");
    expect((await shell.exec("printf saved > /memory/state; cat /memory/state")).stdout).toBe("saved");
    expect(Array.from((await shell.exec("printf '\\377\\000'")).stdoutBytes)).toEqual([255, 0]);
    await filesystem.writeFuseFile(fs, "/run.sh", new TextEncoder().encode("cat /memory/state"));
    expect((await shell.exec("sh /run.sh")).stdout).toBe("saved");
    expect((await shell.exec("printf forbidden > /input/note")).exitCode).not.toBe(0);
    const matched = await shell.exec("[[ abc123 =~ ^([a-z]+)([0-9]+)$ ]] && printf '%s:%s' \"${BASH_REMATCH[1]}\" \"${BASH_REMATCH[2]}\"");
    expect(matched.exitCode).toBe(0);
    expect(matched.stdout).toBe("abc:123");
    expect(matched.stderr).toBe("");
    expect((await shell.exec("[[ abc =~ ^z$ ]]")).exitCode).toBe(1);
    expect((await shell.exec("pattern='['; [[ abc =~ $pattern ]]")).exitCode).toBe(2);
  } finally { await shell.dispose(); }
  await expect(shell.exec("echo closed")).rejects.toThrow();
});

it("rejects duplicate portable registration unless replacement is explicit", async () => {
  for (const replace of [false, true]) {
    const shell = new browser.Shell({ fs: filesystem.createMemoryFuseFileSystem() })
      .use(browser.agentCommands()).use(browser.agentCommands({ replace }));
    try {
      if (replace) expect((await shell.exec("echo replaced")).stdout).toBe("replaced\n");
      else await expect(shell.exec("echo replaced")).rejects.toThrow("Command already registered");
    } finally { await shell.dispose(); }
  }
});

it.each([{ maxCommands: 1 }, { maxOutputBytes: 2 }])("enforces portable command/output budget %j", async limits => {
  const shell = new browser.Shell({ fs: filesystem.createMemoryFuseFileSystem(), limits }).use(browser.agentCommands());
  try { await expect(shell.exec("echo first; echo second")).rejects.toBeInstanceOf(browser.ShellLimitError); }
  finally { await shell.dispose(); }
});

it("enforces the loop budget in the portable runtime", async () => {
  const looping = new browser.Shell({ fs: filesystem.createMemoryFuseFileSystem(), limits: { maxLoopIterations: 3 } });
  try { await expect(looping.exec("while :; do :; done")).rejects.toBeInstanceOf(browser.ShellLimitError); }
  finally { await looping.dispose(); }
});

it("enforces structural parse admission in the portable runtime", async () => {
  expect(browser.boundedShellLimits.maxParseUnits).toBe(65_536);
  expect(() => browser.parseShell(":", 0, { maxParseUnits: 0 })).toThrow(browser.ShellLimitError);
  expect(browser.parseShell(":", 0)).toEqual(browser.parseShell(":"));
  const shell = new browser.Shell({ fs: filesystem.createMemoryFuseFileSystem(), limits: { maxParseUnits: 32 } });
  try {
    await expect(shell.exec(`: ${"w ".repeat(32)}`)).rejects.toMatchObject({ name: "ShellLimitError", limit: "maxParseUnits" });
    expect((await shell.exec(":")).exitCode).toBe(0);
  } finally { await shell.dispose(); }
});

it("cancels active custom commands and disposes the shell", async () => {
  const controller = new AbortController();
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const shell = new browser.Shell({ fs: filesystem.createMemoryFuseFileSystem() }).use({
    name: "wait-for-cancellation",
    setup(host) {
      host.commands.register({ name: "wait-for-cancellation", execute(context) {
        return new Promise((_resolve, reject) => {
          context.signal.addEventListener("abort", () => reject(context.signal.reason), { once: true });
          start();
        });
      } });
    },
  });
  const stopped = new Error("stop browser execution");
  const running = shell.exec("wait-for-cancellation", { signal: controller.signal });
  const rejected = expect(running).rejects.toBe(stopped);
  await started;
  controller.abort(stopped);
  await rejected;
  await shell.dispose();
});


it("portable network factories require an available Fetch or injected transport and validate headers", async () => {
  const consumer = createBrowserProbes();
  expect(await consumer.probeNetwork()).toEqual({ refused: true, valid: 0, invalid: 2, value: 2, multipart: 0, requests: 2, output: [111, 107, 111, 107] });
});

it("uses the public portable trap subpath without the Node signal catalog", async () => {
  const trap = Reflect.get(browser, "PortableTrapExtension") as () => NonNullable<import("../packages/safe-bash/src/shell/types.js").ShellOptions["extensions"]>[number];
  const shell = new browser.Shell({fs: filesystem.createMemoryFuseFileSystem(), extensions: [trap()]}).use(browser.agentCommands());
  try {
    expect(await shell.exec("trap 'printf done' EXIT; printf body")).toMatchObject({exitCode: 0, stdout: "bodydone", stderr: ""});
  } finally { await shell.dispose(); }
});

const portableSamplingAndMatchingCases = [
  ['for ((i=0; i<3; i++)); do printf "é🦊"; done >/dev/null; echo "$i"', '3\n'],
  ['[[ abc123 =~ ([a-z]+)([0-9]+) ]] && printf "%s:%s:%s\\n" "${BASH_REMATCH[0]}" "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"', "abc123:abc:123\n"],
  ['[[ abc =~ z ]]; printf "%s\\n" "$?"', "1\n"],
  ['[[ abc =~ "a.c" ]]; printf "%s\\n" "$?"', "1\n"],
  ["shuf -i 1-1000001 -n 4 > /sample && awk '{ if ($1 < 1 || $1 > 1000001 || seen[$1]++) bad=1 } END { if (NR == 4 && !bad) print \"sampled\"; else exit 1 }' /sample", "sampled\n"],
  ["printf 'é🦊é🦊\\n' | rg -o 'é🦊'", "é🦊\né🦊\n"],
] as const;

it("samples large ranges and matches Unicode in the browser without Node globals", async () => {
  const shell = new browser.Shell({ fs: filesystem.createMemoryFuseFileSystem() }).use(browser.agentCommands());
  try {
    for (const [source, stdout] of portableSamplingAndMatchingCases) {
      expect(await shell.exec(source), source).toMatchObject({ exitCode: 0, stdout, stderr: "" });
    }
  } finally { await shell.dispose(); }
});

it("runs the rg/jq byte pipeline through registry and subpaths in a browser worker", async () => {
  // The published jq engine requires browser Workers and shared memory.
  const sandbox = createContext({ ...browserMedia,
    TextEncoder, TextDecoder, Error, TypeError, Uint8Array, ArrayBuffer, TransformStream,
    ReadableStream, WritableStream, AbortController, AbortSignal, setTimeout, clearTimeout,
    queueMicrotask, crypto: globalThis.crypto, performance, structuredClone,
    wasmModules: wasmAssets.map(asset => asset.module),
  });
  expect(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof require", sandbox)).toBe("undefined:undefined:undefined");
  const browser = runInContext(`(function(){ const module = { exports: {} }; ${byteOperationsSource}; return module.exports; })()`, sandbox);
  for (const entry of ["registry", "subpaths"]) {
    const fs = browser.canonical.createMemoryFuseFileSystem();
    await browser.canonical.writeFuseFile(fs, "/in.txt", new TextEncoder().encode("hello world\n"));
    const shell = new browser.Shell({ fs }).use(browser.baseAgentCommands());
    try {
      if (entry === "subpaths") {
        await shell.exec(":");
        shell.commands.register(browser.leaf_jq(), { replace: true });
      }
      expect(await shell.exec(`rg --json hello /in.txt | jq -r 'select(.type == "match") | .data.lines.text'`), entry)
        .toMatchObject({ exitCode: 0, stdout: "hello world\n\n", stderr: "" });
    } finally { await shell.dispose(); }
  }
});

it("runs shell byte operations and command exports in workerd without nodejs_compat", async () => {
  const cases = [
    ["printf 'é🦊é🦊\\n' | rg -o 'é🦊'", "é🦊\né🦊\n"],
    ["mapfile -t arr <<< \"héllo\"; echo \"${arr[0]}\"", "héllo\n"],
    ["diff -u --label before --label after /in.txt /other.txt", "--- before\n+++ after\n@@ -1 +1 @@\n-hello world\n+goodbye world\n", 1],
    ["PORTABLE=héllo printenv PORTABLE", "héllo\n"],
    ["tar -cf /out.tar -C / in.txt; tar -xOf /out.tar", "hello world\n"],
    ["zip /out.zip /in.txt >/dev/null; unzip -p /out.zip", "hello world\n"],
    ["trap 'echo bye' EXIT; trap -p", "trap -- 'echo bye' EXIT\nbye\n"],
  ];
  const runtime = new Miniflare({
    compatibilityDate: "2026-07-01", cf: false, modulesRoot: root,
    modules: [{ type: "ESModule", path: path.join(root, "worker.mjs"), contents: `
      ${wasmAssets.map((_, index) => `import wasm${index} from "./module-${index}.wasm";`).join("\n")}
      globalThis.wasmModules = [${wasmAssets.map((_, index) => `wasm${index}`).join(",")}];
      if (typeof globalThis.Buffer !== "undefined" || typeof globalThis.process !== "undefined" || typeof globalThis.setImmediate !== "undefined") throw new Error("Host supplied Node globals");
      const browser = (() => { const module = { exports: {} }; ${byteOperationsSource}; return module.exports; })();
      const canonical = browser.canonical;
      export default { async fetch() {
        if (typeof Worker !== "undefined") throw new Error("Recheck workerd media capabilities");
        const results = [];
        for (const entry of ["registry", "subpaths"]) {
          const fs = canonical.createMemoryFuseFileSystem();
          await canonical.writeFuseFile(fs, "/in.txt", new TextEncoder().encode("hello world\\n"));
          await canonical.writeFuseFile(fs, "/other.txt", new TextEncoder().encode("goodbye world\\n"));
          const shell = new browser.Shell({ fs, extensions: [browser.PortableTrapExtension()] })
            .use(browser.baseAgentCommands());
          try {
            if (entry === "subpaths") {
              await shell.exec(":");
              for (const name of ${JSON.stringify(["sed", "awk", "jq", "diff", "tar", "zip", "date", "printenv", "du"])}) {
                shell.commands.register(browser["leaf_" + name](), { replace: true });
              }
            }
            for (const [source] of ${JSON.stringify(cases)}) {
              const { exitCode, stdout, stderr } = await shell.exec(source);
              results.push({ source, exitCode, stdout, stderr });
            }
          } finally { await shell.dispose(); }
        }
        return Response.json(results);
      } };
    ` }, ...wasmAssets.map((asset, index) => ({type: "CompiledWasm" as const, path: path.join(root, `module-${index}.wasm`), contents: asset.bytes}))],
  });
  try {
    const response = await runtime.dispatchFetch("https://portable.test");
    const body = await response.text();
    expect(response.status, body).toBe(200);
    expect(JSON.parse(body)).toEqual(["registry", "subpaths"].flatMap(() => cases.map(([source, stdout, exitCode = 0]) => ({ source, exitCode, stdout, stderr: "" }))));
  } finally { await runtime.dispose(); }
});

it("runs default network factories, Fetch deadlines and authenticated ZIP in workerd", async () => {
  const runtime = new Miniflare({
    compatibilityDate: "2026-07-01", cf: false, modulesRoot: root,
    modules: [{ type: "ESModule", path: path.join(root, "worker.mjs"), contents: `
      ${wasmAssets.map((_, index) => `import wasm${index} from "./module-${index}.wasm";`).join("\n")}
      globalThis.wasmModules = [${wasmAssets.map((_, index) => `wasm${index}`).join(",")}];
      const browser = (() => { const module = { exports: {} }; ${networkArchiveSource}; return module.exports; })();
      const canonical = browser.canonical;
      export default { async fetch() {
        const names = [browser.createCurlCommand().name, browser.createWgetCommand().name, browser.networkCommands().name];
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response("default fetch");
        const defaultResults = [];
        for (const limits of [undefined, { maxUrls: Infinity, maxBufferBytes: Infinity }]) {
          const defaults = new browser.Shell({ fs: canonical.createMemoryFuseFileSystem() }).use(browser.networkCommands({ authorize: () => true, limits }));
          try {
            for (const command of ["curl https://allowed.test/", "wget -q -O - https://allowed.test/"]) {
              const { exitCode, stdout, stderr } = await defaults.exec(command);
              defaultResults.push({ exitCode, stdout, stderr });
            }
          } finally { await defaults.dispose(); }
        }
        globalThis.fetch = originalFetch;
        let timedOutRequestAborted = false;
        const fs = canonical.createMemoryFuseFileSystem();
        await canonical.writeFuseFile(fs, "/input", new TextEncoder().encode("worker secret"));
        const shell = new browser.Shell({ fs }).use(browser.archiveCommands({
          zipHost: { entropy: length => crypto.getRandomValues(new Uint8Array(length)) }
        })).use(browser.networkCommands({
          authorize: () => true,
          transport: browser.createFetchTransport({ fetch: async request => {
            if (new URL(request.url).pathname === "/stall") {
              request.signal.addEventListener("abort", () => { timedOutRequestAborted = true; }, { once: true });
              return new Promise(() => {});
            }
            return new Response("worker response");
          } })
        }));
        const results = [];
        try {
          for (const command of ["curl --connect-timeout 1 https://allowed.test/", "wget -q -O - https://allowed.test/"]) {
            const { exitCode, stdout, stderr } = await shell.exec(command);
            results.push({ exitCode, stdout, stderr });
          }
          const timedOut = await shell.exec("curl --connect-timeout 0.01 https://allowed.test/stall");
          results.push({ timeoutCode: timedOut.exitCode, timedOutRequestAborted, headerDiagnostic: timedOut.stderr.includes("Response headers timed out") });
          const zipped = await shell.exec("zip -Z store --encryption aes-256-ae2 -P password /aes.zip /input");
          const read = await shell.exec("unzip -p -P password /aes.zip");
          const wrong = await shell.exec("unzip -p -P wrong /aes.zip");
          results.push({ zipCode: zipped.exitCode, zipError: zipped.stderr, exitCode: read.exitCode, stdout: read.stdout, stderr: read.stderr, wrongRejected: wrong.exitCode !== 0 });
        } finally { await shell.dispose(); }
        return Response.json({ names, defaultResults, results });
      } };
    ` }, ...wasmAssets.map((asset, index) => ({type: "CompiledWasm" as const, path: path.join(root, `module-${index}.wasm`), contents: asset.bytes}))],
  });
  try {
    const response = await runtime.dispatchFetch("https://portable.test");
    const body = await response.text();
    expect(response.status, body).toBe(200);
    expect(JSON.parse(body)).toEqual({
      names: ["curl", "wget", "network-commands"],
      defaultResults: Array.from({ length: 4 }, () => ({ exitCode: 0, stdout: "default fetch", stderr: "" })),
      results: [
        ...Array.from({ length: 2 }, () => ({ exitCode: 0, stdout: "worker response", stderr: "" })),
        { timeoutCode: 28, timedOutRequestAborted: true, headerDiagnostic: true },
        { zipCode: 0, zipError: "", exitCode: 0, stdout: "worker secret", stderr: "", wrongRejected: true },
      ],
    });
  } finally { await runtime.dispose(); }
});

it("round-trips authenticated ZIP AES in the portable shell without Node crypto or Buffer", async () => {
  const fs = filesystem.createMemoryFuseFileSystem();
  await filesystem.writeFuseFile(fs, "/file", new TextEncoder().encode("secret payload"));
  const shell = new browser.Shell({ fs }).use(browser.archiveCommands({ zip: { compression: "store", encryption: "aes-256-ae2" }, zipHost: { entropy: length => new Uint8Array(length).fill(42) } }));
  try {
    expect(await shell.exec("zip -P test /archive.zip /file")).toMatchObject({exitCode: 0, stderr: ""});
    expect(await shell.exec("unzip -p -P test /archive.zip")).toMatchObject({exitCode: 0, stdout: "secret payload", stderr: ""});
  } finally { await shell.dispose(); }
});


it("exports every required portable plugin", () => {
  for (const name of ["csvcut", "csvgrep", "csvkit", "diff3", "exiftool", "ffmpeg", "fmt", "fold", "htmlq", "imagemagick", "mmdc", "op", "pandoc", "pdfimages", "pdfinfo", "pdftk", "pdftoppm", "pdftotext", "qpdf", "sips", "soffice", "ssconvert", "unrtf", "wkhtmltopdf", "xz"]) expect(typeof Reflect.get(browser, name + "Commands"), name).toBe("function");
});
