import assert from "node:assert/strict";
import test from "node:test";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { build, type Plugin } from "esbuild";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import * as nodeCommands from "../../src/commands/node/index.js";
import { createSafeJsNodeCommand, createSafeJsNodeCommands, safeJsNodeCommands } from "../../src/commands/node/safejs.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

const nativeWasmModules: Plugin = {
  name: "native-wasm-test-modules",
  setup(builder) {
    builder.onLoad({ filter: /\.wasm$/ }, async args => ({
      contents: `export default new WebAssembly.Module(Uint8Array.from(${JSON.stringify([...await readFile(args.path)])}));`, loader: "js"
    }));
  }
};

test("default portable Node executes VFS operations and guest failures without Node globals", async () => {
  const bundled = await build({
    stdin: { resolveDir: fileURLToPath(new URL("../../", import.meta.url)), contents: `
      import { createNodeCommand } from "./src/commands/node/browser.ts";
      import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
      export async function execute(source) {
        const stdout = [], stderr = [];
        const result = await createNodeCommand().execute({
          command: "node", args: ["-e", source], cwd: "/", env: {},
          fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(bytes) { stdout.push(new TextDecoder().decode(bytes)); } },
          stderr: { async write(bytes) { stderr.push(new TextDecoder().decode(bytes)); } },
        });
        return { ...result, stdout: stdout.join(""), stderr: stderr.join("") };
      }
    ` },
    bundle: true, write: false, tsconfigRaw: {}, mainFields: ["browser", "module", "main"], plugins: [nativeWasmModules], platform: "neutral", conditions: ["workerd"],
    format: "esm", target: "es2022", logLevel: "silent",
  });
  const url = "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0]!.text).toString("base64");
  const child = spawnSync(process.execPath, ["--input-type=module"], { encoding: "utf8", input: `
    globalThis.Buffer = undefined; globalThis.process = undefined; globalThis.SharedArrayBuffer = undefined;
    const { execute } = await import(${JSON.stringify(url)});
    console.log(JSON.stringify(await execute('const fs = require("node:fs"); fs.writeFileSync("/a", "é😀"); console.log(fs.readFileSync("/a", "utf8")); throw new Error("boom");')));
  ` });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "node: boom\n");
  assert.equal(result.stdout, "é😀\n");
});

test("zero-argument Node factories execute using the default QuickJS-NG runtime", async () => {
  const root = await import("../../src/index.js");
  for (const [single, collection, plugin] of [
    [nodeCommands.createNodeCommand, nodeCommands.createNodeCommands, nodeCommands.nodeCommands],
    [createSafeJsNodeCommand, createSafeJsNodeCommands, safeJsNodeCommands],
  ] as const) {
    assert.equal(single().name, "node");
    assert.deepEqual(collection().map(command => command.name), ["node"]);
    for (const factory of [single, collection, plugin]) {
      for (const invalid of [null, { runtime: undefined }]) {
        assert.throws(() => Reflect.apply(factory, undefined, [invalid]), TypeError);
      }
    }
    const shell = new root.Shell({ fs: (createMemoryFuseFileSystem()) }).use(plugin());
    try {
      assert.throws(() => plugin().setup({
        commands: new root.CommandRegistry(collection()),
        use() { throw new Error("Unexpected middleware registration"); },
        registerFileSystem() { throw new Error("Unexpected filesystem registration"); },
      }), /already registered/);
      const result = await shell.exec("node -e 'throw new Error(\"guest failure\")'");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "node: guest failure\n");
    } finally { await shell.dispose(); }
  }
});

test("node command entry and root omit the host-only Worker provider", async () => {
  const root = await import("../../src/index.js");
  assert.equal(Object.hasOwn(nodeCommands, "createNodeWorkerProvider"), false);
  assert.equal(Object.hasOwn(root, "createNodeWorkerProvider"), false);
  assert.equal(typeof nodeCommands.nodeCommands, "function");
  assert.equal(typeof nodeCommands.createNodeCommand, "function");
  assert.equal(typeof nodeCommands.createNodeCommands, "function");
});

test("node command module graph excludes worker_threads without replacing supported native modules", async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../../../safe-bash-command-node/src/commands/node/index.ts", import.meta.url))],
    bundle: true, write: false, tsconfigRaw: {}, mainFields: ["browser", "module", "main"], plugins: [nativeWasmModules], metafile: true, platform: "neutral", format: "esm", target: "es2022",
    conditions: ["workerd", "worker", "browser"], external: ["node:*"], logLevel: "silent",
  });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports.map(entry => entry.path));
  assert.equal(imports.includes("node:worker_threads"), false);
  assert.ok(imports.includes("node:util"));
  assert.equal(imports.includes("node:path"), false);
});

test("host provider remains available exclusively through the explicit workspace host subpath", async () => {
  const host = await import("@poe-platform/safe-bash/commands/node/host");
  assert.equal(typeof host.createNodeWorkerProvider, "function");
  assert.throws(() => host.createNodeWorkerProvider({ entry: "relative.js", identity: "explicit-host" }), TypeError);
  const events: string[] = [];
  const provider = host.createNodeWorkerProvider({
    entry: "file:///explicit-not-loaded-engine.mjs", identity: "explicit-host",
    observe: event => { events.push(event.kind); },
  });
  assert.equal(provider.profile, nodeCommands.NODE_PROFILE);
  assert.equal(provider.identity, "explicit-host");
  assert.ok(Object.isFrozen(provider));
  assert.deepEqual(nodeCommands.createNodeCommands({ provider }).map(command => command.name), ["node"]);
  assert.deepEqual(events, []);
});

for (const condition of ["node", "workerd", "worker", "browser"]) {
  test(`public Node factory declarations accept omitted options under ${condition}`, () => {
    assert.deepEqual(platformDiagnostics([
      'import { nodeCommands, createNodeCommands, createNodeCommand, type NodeLibrary } from "@poe-platform/safe-bash";',
      'import { nodeCommands as portableNode } from "@poe-platform/safe-bash/core";',
      'nodeCommands(); createNodeCommands(); createNodeCommand(); portableNode();',
      'const library: NodeLibrary = { example: async () => ({ source: "module.exports = 42", names: [] }) };',
      'nodeCommands({ libraries: [library], limits: { memoryBytes: 67108864 } });',
      'portableNode({ libraries: [library] });',
    ].join("\n"), condition), []);
  });

  test(`workspace host declarations enforce the ${condition} platform boundary`, () => {
    const diagnostics = platformDiagnostics([
      'import { createNodeWorkerProvider as privateHost } from "@poe-platform/safe-bash/commands/node/host";',
      'privateHost({ entry: "file:///engine.mjs", identity: "host" });',
    ].join("\n"), condition);
    assert.deepEqual(diagnostics, condition === "node" ? [] : [2305]);
  });
}

test("private workerd runtime declarations refuse browser imports", () => {
  assert.deepEqual(platformDiagnostics([
    'import { run as privateRun } from "@poe-code/safe-js/workerd";',
    'void privateRun;',
  ].join("\n"), "browser"), [2305]);
});

function platformDiagnostics(source: string, condition: string): number[] {
  const filename = fileURLToPath(new URL("./in-memory-platform-probe.mts", import.meta.url));
  const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true,
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext, customConditions: [condition], types: [] };
  const host = ts.createCompilerHost(options);
  const overlays = new Map<string, string>([[filename, source]]);
  for (const name of ["safe-bash", "safe-js"]) {
    const packageRoot = new URL(`../../../${name}/`, import.meta.url);
    const unavailable = ts.sys.readFile(fileURLToPath(new URL("src/node-unavailable.ts", packageRoot)));
    if (unavailable !== undefined) overlays.set(fileURLToPath(new URL("dist/node-unavailable.d.ts", packageRoot)), unavailable);
  }
  const exists = host.fileExists.bind(host);
  const getSource = host.getSourceFile.bind(host);
  const overlay = (path: string): string | undefined => overlays.get(path)
    ?? (path.endsWith("/node-unavailable.d.ts") ? overlays.get(join(ts.sys.realpath!(dirname(path)), basename(path))) : undefined);
  host.fileExists = path => overlay(path) !== undefined || exists(path);
  host.getSourceFile = (path, version, onError, fresh) => {
    const contents = overlay(path);
    return contents === undefined ? getSource(path, version, onError, fresh) : ts.createSourceFile(path, contents, version, true);
  };
  const program = ts.createProgram([filename], options, host);
  const probe = program.getSourceFile(filename);
  assert(probe);
  return [...program.getSyntacticDiagnostics(probe), ...program.getSemanticDiagnostics(probe)].map(diagnostic => diagnostic.code);
}
