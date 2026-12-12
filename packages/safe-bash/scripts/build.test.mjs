import assert from "node:assert/strict";

import test from "node:test";

import { constants } from "node:fs";

import { createHash } from "node:crypto";

import ts from "typescript";

import { createFsFromVolume, Volume } from "memfs";

import { buildPackage as guardedBuildPackage, publishedSpec } from "./build.mjs";

test("compiler tarball aliases retain their published identities", () => {
  assert.equal(publishedSpec("https://registry.npmjs.org/typescript/-/typescript-7.0.2.tgz"), "npm:typescript@7.0.2");
  assert.equal(publishedSpec("https://registry.npmjs.org/@typescript/typescript6/-/typescript6-6.0.2.tgz"), "npm:@typescript/typescript6@6.0.2");
});

// Keep filesystem-contract tests in memory. Real native check/emit is exercised
// by the package build and installed-consumer checks.
function buildPackage(options) {
  return guardedBuildPackage({ ...options, compiler({ root, configuration, host, checkCancellation }) {
    const parsed = ts.parseJsonConfigFileContent(configuration, host, root);
    const emitted = [];
    const compilerHost = {
      ...ts.createCompilerHost(parsed.options), ...host,
      useCaseSensitiveFileNames: () => true,
      getCanonicalFileName: path => path,
      getDefaultLibFileName: settings => options.tools.typescriptLib + "/" + ts.getDefaultLibFileName(settings),
      getDefaultLibLocation: () => options.tools.typescriptLib,
      getSourceFile(filename, languageVersion) {
        const text = host.readFile(filename);
        return text === undefined ? undefined : ts.createSourceFile(filename, text, languageVersion, true);
      },
      writeFile(filename, text) { emitted.push({ filename, text }); },
    };
    const program = ts.createProgram(parsed.fileNames, parsed.options, compilerHost);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const result = program.emit();
    checkCancellation();
    return {
      status: diagnostics.length ? (result.emitSkipped ? 1 : 2) : 0,
      diagnostics: ts.formatDiagnostics(diagnostics, { getCanonicalFileName: path => path, getCurrentDirectory: () => root, getNewLine: () => "\n" }),
      sources: program.getSourceFiles().map(source => ({ filename: source.fileName, text: source.text })),
      emitted,
    };
  } });
}

const root = "/owned/package";

const tools = { typescriptLib: "/owned/node_modules/typescript/lib", nodeTypes: "/owned/node_modules/@types/node", undiciTypes: "/owned/node_modules/undici-types" };

const globals = "interface Array<T> { length: number; } interface Boolean {} interface Function {} interface CallableFunction {} interface NewableFunction {} interface IArguments {} interface Number {} interface Object {} interface RegExp {} interface String {}";

function fixture(extra = {}, compilerOptions = {}) {
  const volume = Volume.fromJSON({
    [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash", type: "module" }),
    [root + "/tsconfig.json"]: JSON.stringify({ compilerOptions: { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true, types: ["node"], lib: ["ES2023"], ...compilerOptions } }),
    [root + "/tsconfig.build.json"]: JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { rootDir: "src", outDir: "dist", declaration: true, declarationMap: true, sourceMap: true }, include: ["src/**/*.ts"], exclude: ["src/excluded.ts"] }),
    [root + "/src/index.ts"]: 'export const answer: number = 42;\n',
    [root + "/src/excluded.ts"]: 'this is excluded, not silently included',
    [tools.typescriptLib + "/lib.es2023.d.ts"]: globals,
    [tools.nodeTypes + "/package.json"]: JSON.stringify({ name: "@types/node", types: "index.d.ts" }),
    [tools.nodeTypes + "/index.d.ts"]: 'declare const nodeFixture: number;\n',
    [tools.undiciTypes + "/package.json"]: JSON.stringify({ name: "undici-types", types: "index.d.ts" }),
    [tools.undiciTypes + "/index.d.ts"]: 'export interface Dispatcher { dispatch(): void; }\n',
    ...Object.fromEntries(Object.entries(extra).map(([path, value]) => [root + "/" + path, value])),
  });
  const memory = createFsFromVolume(volume);
  const reads = [], metadata = [], listings = [], descriptors = new Set(), writes = [];
  const fileSystem = Object.create(memory);
  fileSystem.lstatSync = path => { metadata.push(String(path)); return memory.lstatSync(path); };
  fileSystem.readdirSync = (path, ...args) => { listings.push(String(path)); return memory.readdirSync(path, ...args); };
  fileSystem.openSync = (path, flags, ...args) => { const nativeFlags = flags; flags = ["O_WRONLY", "O_CREAT", "O_EXCL", "O_TRUNC", "O_NOFOLLOW", "O_NONBLOCK"].reduce((value, name) => value | ((nativeFlags & constants[name]) !== 0 ? memory.constants[name] : 0), 0); const descriptor = memory.openSync(path, flags, ...args); descriptors.add(descriptor); if ((nativeFlags & constants.O_WRONLY) !== 0) writes.push(String(path)); else reads.push(String(path)); return descriptor; };
  fileSystem.closeSync = descriptor => { memory.closeSync(descriptor); descriptors.delete(descriptor); };
  return { volume, memory, fileSystem, reads, metadata, listings, descriptors, writes, output: [], run(args = []) { return buildPackage({ root, tools, fileSystem, args, write: text => this.output.push(text) }); } };
}

for (const defect of ["none", "identity", "version"]) test(`build declarations from exact npm tarball aliases: ${defect}`, async () => {
  const owned = fixture({
    "package.json": JSON.stringify({ name: "@poe-platform/safe-bash", type: "module", devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.3", "@poe-code/safe-js": "https://registry.npmjs.org/@poe-platform/safe-js/-/safe-js-1.0.6.tgz" } }),
    "src/index.ts": 'export { run } from "@poe-code/safe-js/core";',
    "node_modules/safe-bash-contracts/package.json": JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.3" }),
    "node_modules/@poe-code/safe-js/package.json": JSON.stringify({ name: defect === "identity" ? "unexpected" : "@poe-platform/safe-js", version: defect === "version" ? "1.0.5" : "1.0.6", type: "module", exports: { "./core": { types: "./dist/core.d.ts", import: "./dist/core.js" } } }),
    "node_modules/@poe-code/safe-js/dist/core.d.ts": "export declare function run(): void;",
  });
  if (defect === "none") assert.equal((await owned.run()).status, 0, owned.output.join(""));
  else await assert.rejects(owned.run(), /published dependency/);
  assert.equal(owned.descriptors.size, 0);
});

test("third-party tarball dependencies retain their published declaration layout", async () => {
  const owned = fixture({
    "package.json": JSON.stringify({ name: "@poe-platform/safe-bash", type: "module", devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.2" } }),
    "src/index.ts": 'export { answer } from "safe-bash-contracts";',
    "node_modules/safe-bash-contracts/package.json": JSON.stringify({ name: "@poe-platform/safe-bash-contracts", version: "0.0.2", type: "module", exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } }, dependencies: { external: "https://registry.npmjs.org/external/-/external-1.0.0.tgz" } }),
    "node_modules/safe-bash-contracts/dist/index.d.ts": 'export { answer } from "external";',
    "node_modules/external/package.json": JSON.stringify({ name: "external", version: "1.0.0", type: "module", exports: { ".": { types: "./index.d.ts", import: "./index.js" } } }),
    "node_modules/external/index.d.ts": "export declare const answer: number;",
  });
  assert.equal((await owned.run()).status, 0, owned.output.join(""));
  assert.equal(owned.descriptors.size, 0);
});

for (const defect of ["none", "version", "identity", "link", "source"]) test(`build published declarations without sibling workspaces: ${defect}`, async () => {
  const owned = fixture({
    "package.json": JSON.stringify({ name: "@poe-platform/safe-bash", type: "module", devDependencies: { "safe-bash-contracts": "npm:@poe-platform/safe-bash-contracts@0.0.2" } }),
    "src/index.ts": 'export { answer } from "safe-bash-contracts";',
    "node_modules/safe-bash-contracts/package.json": JSON.stringify({ name: defect === "identity" ? "unexpected" : "@poe-platform/safe-bash-contracts", version: defect === "version" ? "0.0.1" : "0.0.2", type: "module", exports: { ".": { types: defect === "source" ? "./src/index.ts" : "./dist/index.d.ts", import: "./dist/index.js" } }, dependencies: { "safe-bash-fixture-engine": "npm:@poe-platform/safe-bash-fixture-engine@0.0.2" } }),
    "node_modules/safe-bash-contracts/dist/index.d.ts": 'export { answer } from "safe-bash-fixture-engine";',
    "node_modules/safe-bash-contracts/src/index.ts": "export const answer = 42;",
    "node_modules/safe-bash-fixture-engine/package.json": JSON.stringify({ name: "@poe-platform/safe-bash-fixture-engine", version: "0.0.2", type: "module", exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } }),
    "node_modules/safe-bash-fixture-engine/dist/index.d.ts": "export declare const answer: number;",
  });
  if (defect === "link") {
    owned.memory.unlinkSync(root + "/node_modules/safe-bash-contracts/dist/index.d.ts");
    owned.memory.symlinkSync(root + "/node_modules/safe-bash-fixture-engine/dist/index.d.ts", root + "/node_modules/safe-bash-contracts/dist/index.d.ts");
  }
  if (defect === "none") assert.equal((await owned.run()).status, 0, owned.output.join(""));
  else await assert.rejects(owned.run());
  assert.equal(owned.reads.some(filename => filename.includes("/node_modules/") && filename.includes("/src/")), false);
  assert.equal(owned.descriptors.size, 0);
});

function afterInputRead(owned, path, action) {
  const open = owned.fileSystem.openSync;
  let selected, acted = false;
  owned.fileSystem.openSync = (...args) => {
    const descriptor = open(...args);
    if (String(args[0]) === path) selected = descriptor;
    return descriptor;
  };
  owned.fileSystem.readFileSync = descriptor => {
    const bytes = owned.memory.readFileSync(descriptor);
    if (descriptor === selected && !acted) { acted = true; action(); }
    return bytes;
  };
}

for (const nested of [false, true]) test(`guarded compiler carries private op declaration closure inside portable dist (nested declarations: ${nested})`, async () => {
  const owned = fixture({
    "package.json": JSON.stringify({ name: "@poe-platform/safe-bash", private: true, type: "module", devDependencies: { "safe-bash-command-op": "*" } }),
    "../safe-bash-command-op/package.json": JSON.stringify({ name: "safe-bash-command-op", private: true, type: "module", exports: { ".": { types: "./dist/index.d.ts" } } }),
    "../safe-bash-command-op/dist/index.d.ts": 'export type { Backend } from "./types.js";',
    "../safe-bash-command-op/dist/types.d.ts": 'export interface Backend { name: string; }',
    "../safe-bash-command-op/dist/unreferenced.d.ts": 'UNREFERENCED SENTINEL',
    "src/commands/op/index.ts": 'export type { Backend } from "safe-bash-command-op"; export type Options = import("safe-bash-command-op").Backend;',
  }, nested ? { declarationDir: root + "/dist/types" } : {});
  const result = await owned.run();
  assert.equal(result.status, 0, owned.output.join(""));
  const declarationDirectory = nested ? "/dist/types" : "/dist";
  const output = owned.memory.readFileSync(root + declarationDirectory + "/commands/op/index.d.ts", "utf8");
  assert.ok(output.includes(nested ? '"../../../internal/op/index.js"' : '"../../internal/op/index.js"'), output);
  assert.ok(!output.includes("safe-bash-command-op"), output);
  assert.equal(owned.memory.readFileSync(root + "/dist/internal/op/index.d.ts", "utf8"), 'export type { Backend } from "./types.js";');
  assert.equal(owned.memory.readFileSync(root + "/dist/internal/op/types.d.ts", "utf8"), 'export interface Backend { name: string; }');
  assert.ok(!owned.reads.includes("/owned/safe-bash-command-op/dist/unreferenced.d.ts"));
  assert.ok(!owned.memory.existsSync(root + "/dist/internal/op/unreferenced.d.ts"));
  const relocated = createFsFromVolume(new Volume());
  for (const path of result.emittedFiles.filter(path => path.endsWith(".d.ts"))) {
    const destination = path.replace(root, "/relocated");
    relocated.mkdirSync(destination.slice(0, destination.lastIndexOf("/")), { recursive: true });
    relocated.writeFileSync(destination, owned.memory.readFileSync(path));
  }
  relocated.writeFileSync("/relocated/globals.d.ts", globals);
  relocated.writeFileSync("/relocated/consumer.ts", `import type { Backend, Options } from ".${declarationDirectory}/commands/op/index.js"; const backend: Backend = { name: "portable" }; const options: Options = backend;`);
  const options = { strict: true, noEmit: true, noLib: true, types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const host = ts.createCompilerHost(options);
  host.fileExists = path => relocated.existsSync(path);
  host.readFile = path => relocated.existsSync(path) ? relocated.readFileSync(path, "utf8") : undefined;
  host.directoryExists = path => relocated.existsSync(path) && relocated.statSync(path).isDirectory();
  host.getSourceFile = (path, version) => { const text = host.readFile(path); return text === undefined ? undefined : ts.createSourceFile(path, text, version, true); };
  const consumer = ts.createProgram(["/relocated/globals.d.ts", "/relocated/consumer.ts"], options, host);
  assert.deepEqual(ts.getPreEmitDiagnostics(consumer).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")), []);
  assert.equal(owned.descriptors.size, 0);
});

test("build emits current ESM, declarations and maps without historical boundary metadata", async () => {
  const owned = fixture();
  const result = await owned.run(["--listEmittedFiles"]);
  assert.equal(result.status, 0, owned.output.join(""));
  assert.deepEqual(result.rootNames, [root + "/src/index.ts"]);
  assert.deepEqual(result.emittedFiles.map(path => path.slice(root.length + 1)).sort(), ["dist/index.d.ts", "dist/index.d.ts.map", "dist/index.js", "dist/index.js.map"]);
  assert.match(owned.memory.readFileSync(root + "/dist/index.js", "utf8"), /export const answer = 42/);
  assert.match(owned.output.join(""), /TSFILE: .*dist\/index.d.ts/);
  assert.ok(owned.reads.includes(tools.nodeTypes + "/index.d.ts"));
  assert.equal(owned.descriptors.size, 0);
});

test("build preserves an admitted paths mapping and compiler noEmit option", async () => {
  const owned = fixture({ "src/index.ts": 'export { value } from "mapped";', "src/value.ts": "export const value = 7;" }, { paths: { mapped: ["./src/value.ts"] } });
  const result = await owned.run(["--noEmit"]);
  assert.equal(result.status, 0, owned.output.join(""));
  assert.equal(owned.writes.length, 0);
  assert.equal(owned.descriptors.size, 0);
});

test("build rejects out-of-scope imports without opening their payload", async () => {
  const owned = fixture({ "src/index.ts": 'import { value } from "../tests/escape.js"; export { value };', "tests/escape.ts": "export const value = 1;" });
  const result = await owned.run(["--noEmit"]);
  assert.notEqual(result.status, 0);
  assert.equal(owned.reads.includes(root + "/tests/escape.ts"), false);
  assert.equal(owned.descriptors.size, 0);
});

test("build preserves genuine semantic diagnostics and noEmitOnError", async () => {
  const owned = fixture({ "src/index.ts": 'export const answer: number = "not a number";' });
  const result = await owned.run(["--noEmitOnError"]);
  assert.notEqual(result.status, 0);
  assert.match(owned.output.join(""), /TS2322/);
  assert.equal(owned.writes.length, 0);
  assert.equal(owned.descriptors.size, 0);
});

test("build invokes existing dist guard before source reads or emit", async () => {
  const owned = fixture();
  owned.memory.mkdirSync("/outside");
  owned.memory.symlinkSync("/outside", root + "/dist");
  await assert.rejects(owned.run(), /output directory/);
  assert.equal(owned.reads.length, 0);
  assert.equal(owned.writes.length, 0);
});

test("build refuses a symlinked output leaf without truncating target", async () => {
  const owned = fixture();
  owned.memory.mkdirSync(root + "/dist");
  owned.memory.symlinkSync(root + "/src/excluded.ts", root + "/dist/index.js");
  await assert.rejects(owned.run(), /link|regular/i);
  assert.equal(owned.memory.readFileSync(root + "/src/excluded.ts", "utf8"), "this is excluded, not silently included");
  assert.equal(owned.descriptors.size, 0);
});

test("build replaces existing outputs without a writable open that changes ctime on macOS", async () => {
  const owned = fixture({ "dist/index.js": "prior output" });
  const target = root + "/dist/index.js";
  const priorInode = owned.memory.lstatSync(target).ino;
  const open = owned.fileSystem.openSync;
  const metadata = owned.fileSystem.lstatSync, descriptorStat = owned.fileSystem.fstatSync;
  let ctimeChanged = false;
  const ctime = stat => { if (ctimeChanged && stat.ino === priorInode) stat.ctimeMs += 1000; return stat; };
  owned.fileSystem.lstatSync = path => ctime(metadata(path));
  owned.fileSystem.fstatSync = descriptor => ctime(descriptorStat(descriptor));
  owned.fileSystem.openSync = (path, flags, ...args) => {
    const descriptor = open(path, flags, ...args);
    if (String(path) === target && (flags & constants.O_WRONLY) !== 0) {
      ctimeChanged = true;
    }
    return descriptor;
  };
  assert.equal((await owned.run()).status, 0, owned.output.join(""));
  assert.notEqual(owned.memory.lstatSync(target).ino, priorInode);
  assert.match(owned.memory.readFileSync(target, "utf8"), /answer = 42/);
  assert.equal(owned.writes.includes(target), false);
  assert.equal(owned.descriptors.size, 0);
  assert.equal(owned.memory.readdirSync(root + "/dist").some(name => name.includes(".emit-")), false);
});

test("build refuses a destination that appears while its new output is prepared", async () => {
  const owned = fixture();
  const target = root + "/dist/index.js";
  const open = owned.fileSystem.openSync;
  owned.fileSystem.openSync = (path, flags, ...args) => {
    const descriptor = open(path, flags, ...args);
    if ((flags & constants.O_WRONLY) !== 0) owned.memory.writeFileSync(target, "other publisher");
    return descriptor;
  };
  await assert.rejects(owned.run(["--sourceMap", "false"]), /appeared before publication/);
  assert.equal(owned.memory.readFileSync(target, "utf8"), "other publisher");
  assert.equal(owned.descriptors.size, 0);
  assert.equal(owned.memory.readdirSync(root + "/dist").some(name => name.includes(".emit-")), false);
});

for (const phase of ["write", "close", "rename"]) test("build preserves prior output when fresh publication fails at " + phase, async () => {
  const owned = fixture({ "dist/index.js": "prior output" });
  const failure = Object.freeze({ phase });
  const target = root + "/dist/index.js";
  const open = owned.fileSystem.openSync, close = owned.fileSystem.closeSync;
  let selected;
  owned.fileSystem.openSync = (path, flags, ...args) => {
    const descriptor = open(path, flags, ...args);
    if ((flags & constants.O_WRONLY) !== 0) selected = descriptor;
    return descriptor;
  };
  owned.fileSystem.writeFileSync = (descriptor, ...args) => { if (phase === "write" && descriptor === selected) throw failure; return owned.memory.writeFileSync(descriptor, ...args); };
  owned.fileSystem.closeSync = descriptor => { close(descriptor); if (phase === "close" && descriptor === selected) throw failure; };
  owned.fileSystem.renameSync = (from, to) => { if (phase === "rename" && String(to) === target) throw failure; return owned.memory.renameSync(from, to); };
  let caught = false;
  try { await owned.run(["--sourceMap", "false"]); } catch (error) { caught = true; assert.equal(error, failure); }
  assert.equal(caught, true);
  assert.equal(owned.memory.readFileSync(target, "utf8"), "prior output");
  assert.equal(owned.descriptors.size, 0);
  assert.equal(owned.memory.readdirSync(root + "/dist").some(name => name.includes(".emit-")), false);
});

test("build refuses declaration output redirection before creating any outputs", async () => {
  const owned = fixture();
  await assert.rejects(owned.run(["--declarationDir", "../escape"]), /dist|declarationDir/);
  assert.equal(owned.writes.length, 0);
  assert.equal(owned.descriptors.size, 0);
});

test("build reports unknown compiler options without reading source payloads", async () => {
  const owned = fixture();
  const result = await owned.run(["--notACompilerOption"]);
  assert.equal(result.status, 1);
  assert.match(owned.output.join(""), /Unknown compiler option/);
  assert.equal(owned.reads.some(path => path.startsWith(root + "/src/")), false);
  assert.equal(owned.descriptors.size, 0);
});

test("build refuses transitive resurrection of an explicitly excluded source", async () => {
  const owned = fixture({ "src/index.ts": 'export { value } from "./excluded.js";', "src/excluded.ts": "export const value = 1;" });
  await assert.rejects(owned.run(), /outside admitted root names/);
  assert.equal(owned.reads.includes(root + "/src/excluded.ts"), false);
  assert.equal(owned.writes.length, 0);
  assert.equal(owned.descriptors.size, 0);
});

test("build accepts an empty project-reference list and retains four-file emit", async () => {
  const owned = fixture();
  const config = JSON.parse(owned.memory.readFileSync(root + "/tsconfig.build.json", "utf8"));
  config.references = [];
  owned.memory.writeFileSync(root + "/tsconfig.build.json", JSON.stringify(config));
  const result = await owned.run();
  assert.equal(result.status, 0, owned.output.join(""));
  assert.equal(result.emittedFiles.length, 4);
  assert.equal(owned.descriptors.size, 0);
});

function optionalFixture(extra = {}) {
  return fixture({
    "package.json": JSON.stringify({ name: "@poe-platform/safe-bash", type: "module", files: ["dist", "!dist/optional.js", "!dist/optional.d.ts", "!dist/optional.js.map", "!dist/optional.d.ts.map", "!dist/commands/yes"] }),
    "tsconfig.build.json": JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { rootDir: "src", outDir: "dist", declaration: true, declarationMap: true, sourceMap: true }, include: ["src/**/*.ts"], exclude: ["src/excluded.ts", "src/optional.ts", "src/commands/yes"] }),
    "tsconfig.optional.json": JSON.stringify({ extends: "./tsconfig.build.json", files: ["src/optional.ts"], include: [] }),
    "src/optional.ts": 'export { answer } from "./index.js"; export { yes } from "./commands/yes/index.js";\n',
    "src/commands/yes/index.ts": 'export { value as yes } from "./helper.js";\n',
    "src/commands/yes/helper.ts": 'export const value: number = 7;\n',
    ...extra,
  });
}

test("optional distribution compiles core entrypoints and optional sources together with byte bindings", async () => {
  const owned = optionalFixture({ "src/standalone.ts": "export const standalone = 19;\n" });
  const result = await buildPackage({ root, tools, fileSystem: owned.fileSystem, profile: "optional", write: text => owned.output.push(text) });
  assert.equal(result.status, 0, owned.output.join(""));
  assert.deepEqual(result.rootNames, [root + "/src/index.ts", root + "/src/standalone.ts", root + "/src/optional.ts"]);
  assert.equal(result.emittedFiles.length, 20);
  assert.ok(owned.memory.readFileSync(root + "/dist/standalone.js", "utf8").includes("standalone"));
  assert.deepEqual(Object.keys(result.emittedHashes).sort(), [...result.emittedFiles].sort());
  for (const [filename, digest] of Object.entries({ ...result.inputHashes, ...result.emittedHashes })) {
    assert.equal(digest, createHash("sha256").update(owned.memory.readFileSync(filename)).digest("hex"), filename);
  }
  for (const filename of ["src/optional.ts", "src/commands/yes/helper.ts", "tsconfig.optional.json", "tsconfig.build.json", "tsconfig.json", "package.json"]) assert.ok(result.inputHashes[root + "/" + filename], filename);
  assert.ok(result.inputHashes[tools.typescriptLib + "/lib.es2023.d.ts"]);
  assert.equal(owned.reads.includes(root + "/src/excluded.ts"), false);
  assert.equal(owned.descriptors.size, 0);
});

test("optional CLI flag selects the same fixed profile without selecting arbitrary projects", async () => {
  const owned = optionalFixture();
  const result = await owned.run(["--optional", "-p", "tsconfig.optional.json"]);
  assert.equal(result.status, 0, owned.output.join(""));
  assert.deepEqual(result.rootNames, [root + "/src/index.ts", root + "/src/optional.ts"]);
  assert.ok(result.inputHashes[root + "/tsconfig.optional.json"]);
  assert.equal(owned.descriptors.size, 0);
});

test("default profile retains root membership, result shape, and optional exclusion", async () => {
  const owned = optionalFixture();
  const result = await owned.run();
  assert.equal(result.status, 0, owned.output.join(""));
  assert.deepEqual(result.rootNames, [root + "/src/index.ts"]);
  assert.deepEqual(Object.keys(result).sort(), ["emittedFiles", "rootNames", "status"]);
  assert.equal(owned.reads.some(filename => filename.endsWith("/optional.ts") || filename.includes("/commands/yes/")), false);
  assert.equal(owned.reads.includes(root + "/tsconfig.optional.json"), false);
  assert.equal(owned.descriptors.size, 0);
});

test("optional compilation never inventories stale output as a fresh emit", async () => {
  const owned = optionalFixture({ "dist/stale.js": "stale", "dist/optional.js": "prior optional" });
  const result = await owned.run(["--optional"]);
  assert.equal(result.status, 0, owned.output.join(""));
  assert.equal(result.emittedFiles.includes(root + "/dist/stale.js"), false);
  assert.equal(Object.hasOwn(result.emittedHashes, root + "/dist/stale.js"), false);
  assert.notEqual(owned.memory.readFileSync(root + "/dist/optional.js", "utf8"), "prior optional");
  assert.equal(owned.memory.readFileSync(root + "/dist/stale.js", "utf8"), "stale");
  assert.equal(owned.descriptors.size, 0);
});

test("optional diagnostics leave prior output untouched and return no eligible emits", async () => {
  const owned = optionalFixture({ "src/commands/yes/helper.ts": "export const value: number = 'invalid';", "dist/optional.js": "previous" });
  const result = await owned.run(["--optional"]);
  assert.equal(result.status, 1);
  assert.match(owned.output.join(""), /TS2322/);
  assert.deepEqual(result.emittedFiles, []);
  assert.deepEqual(result.emittedHashes, {});
  assert.equal(owned.memory.readFileSync(root + "/dist/optional.js", "utf8"), "previous");
  assert.equal(owned.writes.length, 0);
  assert.equal(owned.descriptors.size, 0);
});

test("optional cancellation during an input read closes its descriptor before settling", async () => {
  const owned = optionalFixture();
  const controller = new AbortController();
  afterInputRead(owned, root + "/src/commands/yes/helper.ts", () => controller.abort(0));
  let caught = false;
  try { await buildPackage({ root, tools, fileSystem: owned.fileSystem, profile: "optional", signal: controller.signal }); }
  catch (error) { caught = true; assert.equal(error, 0); }
  assert.equal(caught, true);
  assert.equal(owned.writes.length, 0);
  assert.equal(owned.descriptors.size, 0);
});

test("relocated op declarations preserve linked canonical contract imports", async () => {
  const contract = { type: "module", name: "safe-bash-contracts", version: "0.0.1", private: true, dependencies: {}, devDependencies: {}, exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } };
  const owned = fixture({
    "package.json": JSON.stringify({ name: "@poe-platform/safe-bash", private: true, devDependencies: { "safe-bash-command-op": "*", "safe-bash-contracts": "*" }, poeCode: { integration: { privateWorkspaces: { "safe-bash-contracts": { version: "0.0.1", dependencies: {}, devDependencies: {} } } } } }),
    "../safe-bash-contracts/package.json": JSON.stringify(contract),
    "../safe-bash-contracts/dist/index.d.ts": "export interface Contract { name: string; }",
    "../safe-bash-command-op/package.json": JSON.stringify({ name: "safe-bash-command-op", private: true, exports: { ".": { types: "./dist/index.d.ts" } } }),
    "../safe-bash-command-op/dist/index.d.ts": 'export type { Contract } from "../../safe-bash-contracts/dist/index.js";',
    "src/index.ts": 'export type { Contract } from "safe-bash-command-op";',
  });
  assert.equal((await owned.run()).status, 0, owned.output.join(""));
  assert.ok(owned.memory.readFileSync(root + "/dist/internal/op/index.d.ts", "utf8").includes('from "safe-bash-contracts"'));
});
