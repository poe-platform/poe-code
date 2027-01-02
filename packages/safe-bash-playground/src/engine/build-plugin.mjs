import { build } from "esbuild";
import { existsSync } from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { instrumentRootState } from "./root-state-adapter.mjs";
import { selectBrowserWorker } from "./worker-source-adapter.mjs";

const directory = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function kernelExports(bash, filesystem) {
  return [
    `export { createFalstadCommands } from "safe-bash-command-falstad";`,
    `export { createFilesystemHost, createFilesystemClient, encodeWorkerFailure, decodeWorkerFailure } from ${JSON.stringify(resolve(bash, "worker/filesystem.js"))};`,
    `export { Shell } from ${JSON.stringify(resolve(bash, "shell/index.js"))};`,
    `export { createMemoryFuseFileSystem } from ${JSON.stringify(resolve(dirname(filesystem), "fs/memory/index.js"))};`,
    `export { mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory, statFusePath, realpathFusePath, removeFusePath, readBytes, createQuotaFuseFileSystem, FsError } from ${JSON.stringify(filesystem)};`,
    `export { createAgentCommands } from ${JSON.stringify(resolve(bash, "plugins/index.js"))};`,
    `export { createNodeRegexProvider as createWorkerRegexProvider } from ${JSON.stringify(resolve(bash, "commands/regex-execution/client.js"))};`
  ].join("\n");
}

function resolveBrowserBuiltin(id, worker, polyfillsRoot, importer) {
  if (["node:stream/web", "node:perf_hooks"].includes(id)) return resolve(directory, "platform.ts");
  if (id === "node:worker_threads") return resolve(directory, worker ? "worker-context.mjs" : "workers.mjs");
  if (["node:buffer", "node:util"].includes(id)) return resolve(directory, "browser-builtins.mjs");
  if (id === "node:crypto") return resolve(directory, "browser-crypto.mjs");
  if (id === "node:stream/promises") return resolve(directory, "browser-streams.mjs");
  if (id === "node:zlib") return resolve(directory, "browser-zlib.mjs");
  if (id === "node:timers") return resolve(directory, "browser-timers.mjs");
  if (id === "node:timers/promises") return resolve(directory, "browser-timer-promises.mjs");
  const name = id.slice(5);
  if (["path", "stream"].includes(name)) return resolve(polyfillsRoot, "nodelibs/browser", `${name}.js`);
  throw new Error(`Unsupported Node capability in browser engine: ${id} from ${importer}`);
}

export async function buildBrowserEngine(options = {}) {
  const bash = resolve(dirname(findPackageJSON("@poe-platform/safe-bash", import.meta.url)), "dist");
  const filesystem = resolve(dirname(findPackageJSON("@poe-platform/safe-fs", resolve(bash, "index.js"))), "dist/core.js");
  const polyfillsRoot = resolve(require.resolve("@jspm/core/nodelibs/buffer"), "../../..");
  const sources = {};
  const inputs = new Set();
  const adapters = new Map([
    [resolve(bash, "shell/shell.js"), { transform: instrumentRootState }],
    [resolve(bash, "commands/regex-execution/client.js"), { transform: selectBrowserWorker, identity: "regex" }],
    [resolve(bash, "commands/regex-execution/ere/transport/owner.js"), { transform: selectBrowserWorker, identity: "ere" }]
  ]);
  const browserPlugin = (worker = false) => ({
    name: "safe-bash-explicit-browser-platform",
    setup(builder) {
      builder.onLoad({ filter: /\.js$/ }, async (args) => {
        const adapter = adapters.get(args.path);
        if (!adapter) return;
        return {
          contents: adapter.transform(await readFile(args.path, "utf8"), adapter.identity),
          resolveDir: dirname(args.path)
        };
      });
      builder.onResolve({ filter: /^virtual:safe-bash-worker-sources$/ }, () => ({
        path: "workers",
        namespace: "safe-bash-browser"
      }));
      builder.onLoad({ filter: /^workers$/, namespace: "safe-bash-browser" }, () => ({
        contents: `export const sources = ${JSON.stringify(sources)};`,
        resolveDir: directory
      }));
      builder.onResolve({ filter: /^virtual:safe-bash-kernel$/ }, () => ({
        path: "kernel",
        namespace: "safe-bash-browser"
      }));
      builder.onLoad({ filter: /^kernel$/, namespace: "safe-bash-browser" }, () => ({
        contents: kernelExports(bash, filesystem),
        resolveDir: directory
      }));
      builder.onResolve({ filter: /.*/ }, args => {
        // The shell's forwarders and recursive canonical lookups already
        // resolve its embedded contracts; redirecting those creates a cycle.
        if (!args.pluginData?.canonicalRuntime && !args.importer.startsWith(bash + sep) &&
            (args.path === "safe-bash-contracts" || args.path.startsWith("safe-bash-contracts/"))) {
          const entry = args.path === "safe-bash-contracts" ? "index" : args.path.slice("safe-bash-contracts/".length);
          return { path: resolve(bash, "contracts", entry + ".js") };
        }
      });
      builder.onResolve({ filter: /^(?:poe-code|@poe-code)\/safe-fs(?:\/(?:core|runtime-core))?$/ }, () => ({
        path: "filesystem",
        namespace: "safe-bash-browser"
      }));
      builder.onLoad({ filter: /^filesystem$/, namespace: "safe-bash-browser" }, () => ({
        contents: `export * from ${JSON.stringify(filesystem)};`,
        resolveDir: directory
      }));
      builder.onResolve({ filter: /^(?:safe-bash-contracts(?:\/|$)|@(?:poe-code|poe-platform)\/safe-fs\/)/ }, (args) => {
        if (args.pluginData?.canonicalRuntime) return;
        return builder.resolve(args.path.replace(/^@poe-code\/safe-fs/, "@poe-platform/safe-fs"), {
          kind: args.kind,
          resolveDir: bash,
          pluginData: { canonicalRuntime: true }
        });
      });
      builder.onResolve({ filter: /^node:/ }, (args) => ({
        path: resolveBrowserBuiltin(args.path, worker, polyfillsRoot, args.importer)
      }));
    }
  });
  const shared = {
    bundle: true,
    write: false,
    platform: "browser",
    target: "es2022",
    // Installed packages must share runtime identities without source-only TS aliases.
    tsconfigRaw: { compilerOptions: { paths: {} } },
    minify: options.minify ?? false,
    metafile: true,
    inject: [resolve(directory, "platform.ts")]
  };
  for (const [identity, entry] of [
    ["regex", "commands/regex-execution/worker.js"],
    ["ere", "commands/regex-execution/ere/transport/worker-entry.js"]
  ]) {
    const compiled = await build({
      ...shared,
      entryPoints: [resolve(bash, entry)],
      format: "iife",
      minify: true,
      plugins: [browserPlugin(true)]
    });
    sources[identity] = compiled.outputFiles[0].text;
    for (const input of Object.keys(compiled.metafile.inputs)) inputs.add(input);
  }
  const result = options.workersOnly ? undefined : await build({
    ...shared,
    define: options.define,
    ...(options.entry
      ? { entryPoints: [resolve(directory, options.entry)] }
      : options.kernelOnly
      ? { stdin: { contents: 'export * from "virtual:safe-bash-kernel"; export { Worker, browserWorkerRuntime } from "./workers.mjs";', resolveDir: directory } }
      : { entryPoints: [resolve(directory, "index.ts")] }),
    format: "esm",
    ...(options.kernelOnly ? { splitting: true, outdir: "assets", entryNames: "safe-bash-kernel" } : {}),
    plugins: [browserPlugin()]
  });
  if (result) for (const input of Object.keys(result.metafile.inputs)) inputs.add(input);
  const outputFiles = [...result?.outputFiles ?? []];
  for (const input of inputs) {
    const packageName = basename(dirname(dirname(input)));
    if (!packageName.startsWith("safe-bash-command-") || !packageName.endsWith("-wasm") || basename(input) !== "index.js") continue;
    const runtime = resolve(dirname(input), "runtime");
    for (const name of await readdir(runtime)) {
      const filename = name === "THIRD_PARTY_LICENSES.txt" ? `${packageName}-${name}` : name;
      outputFiles.push({ path: resolve("assets/runtime", filename), contents: await readFile(resolve(runtime, name)) });
    }
  }
  return {
    code: result?.outputFiles[0].text ?? "",
    outputFiles,
    bash,
    filesystem,
    polyfillsRoot,
    adapters,
    workerSources: sources,
    inputs: [...inputs],
    license: await readFile(resolve(directory, "../../../../LICENSE"), "utf8"),
    platformLicense: await readFile(resolve(polyfillsRoot, "LICENSE"), "utf8"),
    hashesLicense: await readFile(resolve(dirname(require.resolve("@noble/hashes/sha2.js")), "LICENSE"), "utf8")
  };
}

export function safeBashBrowserPlugin() {
  let compiled;
  let production = false;
  const watched = new Set();
  const prepare = () => compiled ??= buildBrowserEngine({ kernelOnly: true, minify: production });
  const globals = {
    name: "safe-bash-module-globals",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:safe-bash-globals$/ }, () => ({ path: "globals", namespace: "safe-bash-globals" }));
      builder.onLoad({ filter: /^globals$/, namespace: "safe-bash-globals" }, () => ({
        contents: `export { Buffer, setImmediate, clearImmediate, setTimeout, clearTimeout, TransformStream, performance } from ${JSON.stringify(resolve(directory, "platform.ts"))};`
      }));
    }
  };
  return {
    name: "safe-bash-browser-kernel",
    enforce: "pre",
    configResolved(config) {
      production = config.command === "build";
    },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const pathname = new URL(request.url, "http://localhost").pathname;
        if (!pathname.startsWith("/@safe-bash/")) return next();
        try {
          const result = await prepare();
          for (const input of result.inputs.map(input => resolve(input)).filter(file => existsSync(file))) {
            if (!watched.has(input)) server.watcher.add(input);
            watched.add(input);
          }
          const file = result.outputFiles.find(file => file.path === resolve("assets", pathname.slice("/@safe-bash/".length)));
          if (!file) return next();
          response.setHeader("Content-Type", pathname.endsWith(".wasm") ? "application/wasm" : pathname.endsWith(".txt") ? "text/plain" : "text/javascript");
          response.end(file.contents);
        } catch (error) { next(error); }
      });
    },
    resolveId(id, importer) {
      // Both servers use the compiled kernel, including bundled CommonJS dependencies.
      if (id === "virtual:safe-bash-kernel" ||
          (importer && resolve(dirname(importer), id) === resolve(directory, "workers.mjs"))) {
        return { id: production ? "./safe-bash-kernel.js" : "/@safe-bash/safe-bash-kernel.js", external: true };
      }
      if (id === "virtual:safe-bash-worker-sources") return "\0safe-bash-browser-workers";
      if (["poe-code/safe-fs", "poe-code/safe-fs/core", "@poe-code/safe-fs", "@poe-code/safe-fs/core"].includes(id)) return "\0safe-bash-browser-filesystem";
      if (id.startsWith("node:")) return prepare().then(result => resolveBrowserBuiltin(id, false, result.polyfillsRoot, importer));
    },
    async load(id) {
      if (!["\0safe-bash-browser-kernel", "\0safe-bash-browser-workers", "\0safe-bash-browser-filesystem"].includes(id)) return;
      const result = await prepare();
      for (const file of [...result.inputs.map(input => resolve(input)).filter(file => existsSync(file)), result.filesystem]) {
        this.addWatchFile(file);
        watched.add(file);
      }
      for (const name of ["platform.ts", "worker-context.mjs", "workers.mjs"]) this.addWatchFile(resolve(directory, name));
      if (id === "\0safe-bash-browser-kernel") return kernelExports(result.bash, result.filesystem);
      if (id === "\0safe-bash-browser-workers") return `export const sources = ${JSON.stringify(result.workerSources)};`;
      return `export * from ${JSON.stringify(result.filesystem)};`;
    },
    async transform(code, id) {
      const filename = id.split("?")[0];
      if (!filename.endsWith(".js")) return;
      const prepared = await prepare();
      if (!filename.startsWith(`${prepared.bash}/`) && !filename.startsWith(`${dirname(prepared.filesystem)}/`)) return;
      const adapter = prepared.adapters.get(filename);
      const transformed = await build({
        stdin: { contents: adapter ? adapter.transform(code, adapter.identity) : code, resolveDir: dirname(filename), sourcefile: filename, loader: "js" },
        bundle: false,
        write: false,
        format: "esm",
        platform: "browser",
        target: "es2022",
        inject: ["virtual:safe-bash-globals"],
        plugins: [globals]
      });
      return { code: transformed.outputFiles[0].text, map: null };
    },
    watchChange(id) {
      if (id.startsWith(`${directory}/`) || watched.has(id)) compiled = undefined;
    },
    async generateBundle() {
      if (production) {
        const result = await prepare();
        for (const file of result.outputFiles) {
          this.emitFile({ type: "asset", fileName: `assets/${relative(resolve("assets"), file.path)}`, source: file.contents });
        }
      }
      if (compiled) {
        const result = await compiled;
        this.emitFile({
          type: "asset",
          fileName: "safe-bash-engine.LICENSE.txt",
          source: result.license
        });
        this.emitFile({
          type: "asset",
          fileName: "browser-platform.LICENSE.txt",
          source: result.platformLicense
        });
        this.emitFile({
          type: "asset",
          fileName: "browser-hashes.LICENSE.txt",
          source: result.hashesLicense
        });
      }
    }
  };
}
