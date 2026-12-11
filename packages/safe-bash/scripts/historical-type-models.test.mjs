import assert from "node:assert/strict";
import * as fs from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import test from "node:test";
import { createFsFromVolume, Volume } from "memfs";
import ts from "typescript";
import { loadBoundaries } from "./integration-inputs.mjs";
import { readRegularInput } from "./typecheck-integration-inputs.mjs";
import { admitHistoricalTypeModels, createHistoricalCompilerHost, historicalTypeModelDefinitions, historicalMemoryTypeModelDefinition, historicalPruningTypeModelDefinition, historicalWebDavTypeModelDefinition, historicalPruningConsumerTypeModelDefinition, historicalFacadeTypeModelDefinition, checkHistoricalSources } from "./historical-type-models.mjs";
import { currentProfile } from "../tests/plugins/stream-five-public/current-profile.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const actualBoundaries = loadBoundaries(packageRoot);
const boundaries = { heldSourceFiles: [], heldEvidenceDirectories: [] };
const root = "/package";
const options = { strict: true, noEmit: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2023, types: [], noLib: true };

function fixture() {
  const files = {
    "/package/package.json": '{"type":"module"}',
    "/package/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], noLib: true }, files: ["tests/check.ts"] }),
    "/package/tests/check.ts": 'export const wrong: string = 1;\nexport function untyped(value) { return value; }\n',
    "/package/tests/normal.ts": "export const ordinary = 1;\n",
    "/package/src/fs/memory/index.ts": 'export type FileType = "file" | "directory" | "symlink" | "character"; export interface FileSystem { lstat(path: string): Promise<{ type: FileType; mode: number }>; } export declare function createDeviceFileSystem(filesystem: FileSystem): FileSystem; export declare class MemoryFileSystem implements FileSystem { private identity; lstat(path: string, options?: { signal?: AbortSignal }): Promise<{ type: FileType; mode: number }>; stat(path: string): Promise<{ type: FileType }>; }\n',
  };
  for (const definition of historicalTypeModelDefinitions) {
    for (const input of [definition, ...definition.callers]) {
      files[join(root, input.path)] = readRegularInput(packageRoot, input.path, input.bytes, fs, actualBoundaries);
    }
  }
  const model = historicalMemoryTypeModelDefinition;
  files[join(root, model.path)] = readRegularInput(packageRoot, model.path, model.bytes, fs, actualBoundaries);
  for (const definition of [historicalPruningTypeModelDefinition, historicalPruningConsumerTypeModelDefinition, historicalWebDavTypeModelDefinition, historicalFacadeTypeModelDefinition]) {
    for (const input of [definition, ...definition.inputs]) files[join(root, input.path)] = readRegularInput(packageRoot, input.path, input.bytes, fs, actualBoundaries);
    for (const input of definition.inputs) for (const edge of input.imports ?? []) files[join(root, edge.resolvedPath)] ??= "export {};\n";
  }
  const fileSystem = createFsFromVolume(Volume.fromJSON(files));
  const system = {
    ...ts.sys,
    getCurrentDirectory: () => root,
    fileExists: path => { try { return fileSystem.statSync(path).isFile(); } catch { return false; } },
    directoryExists: path => { try { return fileSystem.statSync(path).isDirectory(); } catch { return false; } },
    readFile: path => { try { return fileSystem.readFileSync(path, "utf8"); } catch { return undefined; } },
    readDirectory: () => assert.fail("explicit tiny config must not scan directories"),
    realpath: path => fileSystem.realpathSync(path),
    writeFile: () => assert.fail("compile-only host must not emit"),
  };
  const baseHost = {
    ...ts.createCompilerHost(options),
    ...system,
    useCaseSensitiveFileNames: () => true,
    getDefaultLibFileName: () => "/package/compiler-fixtures/lib.es5.d.ts",
    getDefaultLibLocation: () => "/package/compiler-fixtures",
    getSourceFile: (path, languageVersion) => {
      const text = system.readFile(path);
      return text === undefined ? undefined : ts.createSourceFile(path, text, languageVersion, true);
    },
  };
  return { fileSystem, system, baseHost };
}

function addStandardLibrary(fileSystem) {
  const libraryRoot = dirname(ts.getDefaultLibFilePath(options));
  fileSystem.mkdirSync("/package/compiler-fixtures", { recursive: true });
  for (const name of ["lib.es5.d.ts", "lib.decorators.d.ts", "lib.decorators.legacy.d.ts"]) {
    fileSystem.writeFileSync("/package/compiler-fixtures/" + name, readRegularInput(libraryRoot, name, 300000));
  }
}

test("maintained checker compiles the native current stream profile while preserving its sealed input", () => {
  const specimen = fixture();
  const path = "tests/commands/stream-next-stress/independent.review.ts";
  const original = fs.readFileSync(join(packageRoot, path));
  specimen.fileSystem.mkdirSync(dirname(join(root, path)), { recursive: true });
  specimen.fileSystem.writeFileSync(join(root, path), original);
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], noLib: true }, files: [path],
  }));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  const source = result.program.getSourceFile(join(root, path)).text;
  assert.ok(source.includes("function shell(fs: FuseFileSystem"));
  assert.ok(source.includes("async write(ino, fh, offset, chunk"));
  assert.ok(source.includes("async read(_ino, _fh, _offset, _size"));
  assert.deepEqual(specimen.fileSystem.readFileSync(join(root, path)), original);
  specimen.fileSystem.appendFileSync(join(root, path), "\n");
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical harness must remain byte-exact/);
});

test("current stream profile sets up, snapshots and compares native FUSE entries without a retired facade", async () => {
  const original = fs.readFileSync(join(packageRoot, "tests/commands/stream-next-stress/independent.review.ts"));
  const migrated = currentProfile(original).source;
  const parsed = ts.createSourceFile("current.ts", migrated, ts.ScriptTarget.Latest, true);
  const selected = new Set(["filesystem", "setup", "snapshot", "assertSameEntry", "intercept"]);
  const functions = parsed.statements.filter(statement => ts.isFunctionDeclaration(statement) && selected.has(statement.name?.text));
  assert.equal(functions.length, selected.size);
  const core = await import("@poe-code/safe-fs/runtime-core");
  const memory = await import("@poe-code/safe-fs/fs/memory");
  const roots = [];
  const source = ts.transpileModule(functions.map(statement => statement.getText(parsed)).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
  }).outputText;
  const harness = new Script(`(() => { ${source}\nreturn { filesystem, setup, snapshot, assertSameEntry, intercept }; })()`).runInNewContext({
    ...core, ...memory, roots, assert, Buffer, TextDecoder, base64: value => Buffer.from(value).toString("base64"),
  });
  const storage = await harness.filesystem("memory");
  assert.deepEqual(roots, [storage]);
  const entries = [
    { path: "nested", type: "directory" },
    { path: "nested/résumé", type: "file", bytes: Buffer.from([0, 255, 10]).toString("base64") },
    { path: "link", type: "symlink", target: "nested/résumé" },
    { path: "hard", type: "hardlink", target: "nested/résumé" },
    { path: "other", type: "file", bytes: Buffer.from("different").toString("base64") },
  ];
  try {
    await harness.setup(storage, entries);
    await harness.assertSameEntry(storage, "/fixture/nested/résumé", "/fixture/hard");
    await harness.assertSameEntry(storage, "/fixture/nested/résumé", "/fixture/link");
    await assert.rejects(harness.assertSameEntry(storage, "/fixture/hard", "/fixture/other"), assert.AssertionError);
    assert.deepEqual(JSON.parse(JSON.stringify(await harness.snapshot(storage))), [
      { path: "hard", type: "file", bytes: "AP8K" },
      { path: "link", type: "symlink", target: "nested/résumé" },
      { path: "nested", type: "directory" },
      { path: "nested/résumé", type: "file", bytes: "AP8K" },
      { path: "other", type: "file", bytes: Buffer.from("different").toString("base64") },
    ]);
    let reads = 0;
    const wrapped = harness.intercept(storage, { read(...args) { reads++; return storage.read(...args); } });
    assert.deepEqual(await core.readFuseFile(wrapped, "/fixture/hard"), Uint8Array.of(0, 255, 10));
    assert.ok(reads > 0);
  } finally { await storage.destroy(); }
});

test("selected historical pruning callers use a hashed declaration without qualifying the old evidence or current runtime", () => {
  const specimen = fixture();
  const definition = historicalPruningTypeModelDefinition;
  for (const input of [definition, ...definition.inputs]) {
    specimen.fileSystem.mkdirSync(dirname(join(root, input.path)), { recursive: true });
    specimen.fileSystem.writeFileSync(join(root, input.path), readRegularInput(packageRoot, input.path, input.bytes));
  }
  specimen.fileSystem.writeFileSync(join(root, "src/index.ts"), 'export class Shell {}\n');
  for (const input of definition.inputs) for (const edge of input.imports ?? []) {
    const path = join(root, edge.resolvedPath);
    if (specimen.fileSystem.existsSync(path)) continue;
    specimen.fileSystem.mkdirSync(dirname(path), { recursive: true });
    specimen.fileSystem.writeFileSync(path, "export {};\n");
  }
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], noLib: true },
    files: definition.inputs.map(input => input.path),
  }));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  const model = join(root, definition.path.slice(0, -".fixture".length));
  assert.equal(specimen.fileSystem.existsSync(model), false);
  assert.ok(result.program.getSourceFile(model).isDeclarationFile);
  assert.notEqual(definition.inputs[0].sha256, definition.originalHarnessSha256);
  assert.match(definition.qualification, /no original-evidence or current-runtime qualification/);
  for (const input of definition.inputs) {
    const path = join(root, input.path), original = specimen.fileSystem.readFileSync(path);
    assert.equal(result.program.getSourceFile(path).text, original.toString());
    const changed = Buffer.from(original);
    changed[0] ^= 1;
    specimen.fileSystem.writeFileSync(path, changed);
    assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical input hash changed/);
    specimen.fileSystem.writeFileSync(path, original);
  }
  specimen.fileSystem.writeFileSync(model, "export {};\n");
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical runtime\/model path must remain absent/);
});

for (const entry of ["src/index.ts", "dist/index.d.ts"]) test(`sealed WebDAV public types authenticate their historical filesystem import through ${entry}`, () => {
  const specimen = fixture(), definition = historicalWebDavTypeModelDefinition;
  for (const input of [definition, ...definition.inputs]) {
    specimen.fileSystem.mkdirSync(dirname(join(root, input.path)), { recursive: true });
    specimen.fileSystem.writeFileSync(join(root, input.path), readRegularInput(packageRoot, input.path, input.bytes));
  }
  specimen.fileSystem.mkdirSync(dirname(join(root, entry)), { recursive: true });
  specimen.fileSystem.writeFileSync(join(root, entry), 'export {};\n');
  const input = definition.inputs[0], path = join(root, input.path);
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], noLib: true,
      paths: { "virtual-bash": ["./" + entry] } }, files: [input.path],
  }));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  const model = join(root, definition.path.slice(0, -".fixture".length));
  assert.ok(result.program.getSourceFile(model).isDeclarationFile);
  assert.equal(specimen.fileSystem.existsSync(model), false);
  assert.equal(result.program.getSourceFile(path).text, specimen.fileSystem.readFileSync(path, "utf8"));
  const config = specimen.fileSystem.readFileSync(join(root, "tsconfig.json"), "utf8");
  const redirected = JSON.parse(config);
  redirected.compilerOptions.paths["virtual-bash"] = ["./tests/normal.ts"];
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify(redirected));
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical import resolution changed/);
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), config);
  specimen.fileSystem.appendFileSync(path, "\n");
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical input (size|hash) changed|unadmitted type-input/);
});

function admittedFixture() {
  const specimen = fixture();
  const admission = admitHistoricalTypeModels(root, specimen.fileSystem, boundaries);
  const host = createHistoricalCompilerHost(options, admission, specimen.baseHost);
  return { ...specimen, admission, host };
}

test("dated pruning consumer authenticates both retired internal imports without qualifying old evidence", () => {
  const specimen = fixture(), definition = historicalPruningConsumerTypeModelDefinition;
  for (const input of [definition, ...definition.inputs]) {
    specimen.fileSystem.mkdirSync(dirname(join(root, input.path)), { recursive: true });
    specimen.fileSystem.writeFileSync(join(root, input.path), readRegularInput(packageRoot, input.path, input.bytes));
  }
  const input = definition.inputs[0], path = join(root, input.path);
  for (const edge of input.imports) {
    specimen.fileSystem.mkdirSync(dirname(join(root, edge.resolvedPath)), { recursive: true });
    specimen.fileSystem.writeFileSync(join(root, edge.resolvedPath), "export {};\n");
  }
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], noLib: true,
      paths: { "@poe-code/safe-fs/runtime-core": ["../safe-fs/src/runtime-core.ts"] } }, files: [input.path],
  }));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  const model = join(root, definition.path.slice(0, -".fixture".length));
  assert.ok(result.program.getSourceFile(model)?.isDeclarationFile);
  const source = result.program.getSourceFile(path);
  for (const edge of input.imports) {
    const literal = source.statements.find(statement => ts.isImportDeclaration(statement) && statement.moduleSpecifier.text === edge.specifier).moduleSpecifier;
    assert.equal(result.program.getResolvedModuleFromModuleSpecifier(literal, source).resolvedModule.resolvedFileName, model);
  }
  assert.equal(specimen.fileSystem.existsSync(model), false);
  assert.notEqual(input.sha256, definition.originalHarnessSha256);
  assert.match(definition.qualification, /no original-evidence or current-runtime qualification/);
  assert.equal(source.text, specimen.fileSystem.readFileSync(path, "utf8"));
  for (const input of definition.inputs) {
    const path = join(root, input.path), original = specimen.fileSystem.readFileSync(path);
    const changed = Buffer.from(original);
    changed[0] ^= 1;
    specimen.fileSystem.writeFileSync(path, changed);
    assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical input hash changed/);
    specimen.fileSystem.writeFileSync(path, original);
  }
  specimen.fileSystem.writeFileSync(model, "export {};\n");
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical runtime\/model path must remain absent/);
});

test("dated network, jq and du imports use only their authenticated compile-only pathname model", () => {
  const specimen = fixture(), definition = historicalFacadeTypeModelDefinition;
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], noLib: true,
      paths: { "@poe-code/safe-fs/runtime-core": ["../safe-fs/src/runtime-core.ts"] } },
    files: definition.inputs.map(input => input.path),
  }));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  const model = join(root, definition.path.slice(0, -".fixture".length));
  assert.ok(result.program.getSourceFile(model).isDeclarationFile);
  assert.ok(result.program.getSourceFile(join(root, "scripts/historical-type-models/memory-filesystem.d.mts")).isDeclarationFile);
  for (const input of definition.inputs) {
    const path = join(root, input.path), original = specimen.fileSystem.readFileSync(path);
    const source = result.program.getSourceFile(path);
    assert.equal(source.text, original.toString());
    const literals = [];
    const inspect = node => {
      if (ts.isImportDeclaration(node)) literals.push(node.moduleSpecifier);
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) literals.push(node.arguments[0]);
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) literals.push(node.argument.literal);
      ts.forEachChild(node, inspect);
    };
    inspect(source);
    for (const edge of input.imports) {
      const matches = literals.filter(literal => ts.isStringLiteral(literal) && literal.text === edge.specifier);
      assert.equal(matches.length, edge.occurrences ?? 1);
      for (const literal of matches) assert.equal(result.program.getResolvedModuleFromModuleSpecifier(literal, source).resolvedModule.resolvedFileName, model);
    }
    const changed = Buffer.from(original);
    changed[0] ^= 1;
    specimen.fileSystem.writeFileSync(path, changed);
    assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical input hash changed/);
    specimen.fileSystem.writeFileSync(path, original);
  }
  specimen.fileSystem.writeFileSync(model, "export {};\n");
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical runtime\/model path must remain absent/);
});

for (const target of ["../safe-fs/src/runtime-core.ts", "../safe-fs/dist/runtime-core.d.ts"]) test(`historical runtime-core import admits exactly the selected source or declaration route: ${target}`, () => {
  const specimen = fixture();
  const input = historicalFacadeTypeModelDefinition.inputs.find(input => input.path.endsWith("/typed-oldstats.ts"));
  specimen.fileSystem.mkdirSync(dirname(join(root, target)), { recursive: true });
  specimen.fileSystem.writeFileSync(join(root, target), "export {};\n");
  const config = { compilerOptions: { strict: true, module: "NodeNext", types: [], noLib: true,
    paths: { "@poe-code/safe-fs/runtime-core": [target] } }, files: [input.path] };
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  const source = result.program.getSourceFile(join(root, input.path));
  const literal = source.statements[0].moduleSpecifier;
  assert.equal(result.program.getResolvedModuleFromModuleSpecifier(literal, source).resolvedModule.resolvedFileName,
    join(root, historicalFacadeTypeModelDefinition.path.slice(0, -".fixture".length)));
  config.compilerOptions.paths["@poe-code/safe-fs/runtime-core"] = ["./tests/normal.ts"];
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config));
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical import resolution changed/);
});

function resolveImport(host, path, specifier, compilerOptions = options) {
  const source = host.getSourceFile(path, ts.ScriptTarget.ES2023) ?? ts.createSourceFile(path, "", ts.ScriptTarget.ES2023, true);
  const literal = ts.createSourceFile(path, `import ${JSON.stringify(specifier)};`, ts.ScriptTarget.ES2023, true).statements[0].moduleSpecifier;
  return host.resolveModuleNameLiterals([literal], path, undefined, compilerOptions, source, undefined)[0].resolvedModule;
}

test("ordinary sibling imports reuse resolution probes only within one compiler host", () => {
  const specimen = fixture();
  const admission = admitHistoricalTypeModels(root, specimen.fileSystem, boundaries);
  let probes = 0;
  const baseHost = { ...specimen.baseHost, fileExists(path) { probes++; return specimen.baseHost.fileExists(path); } };
  const host = createHistoricalCompilerHost(options, admission, baseHost);
  const first = resolveImport(host, "/package/tests/first.ts", "./normal.js");
  const firstProbes = probes;
  assert.ok(firstProbes > 0);
  assert.equal(first.resolvedFileName, "/package/tests/normal.ts");
  assert.deepEqual(resolveImport(host, "/package/tests/second.ts", "./normal.js"), first);
  assert.equal(probes, firstProbes, "a sibling import should reuse its ordinary resolution");
  const independent = createHistoricalCompilerHost(options, admission, baseHost);
  assert.deepEqual(resolveImport(independent, "/package/tests/third.ts", "./normal.js"), first);
  assert.ok(probes > firstProbes, "a new compiler host must not inherit cached filesystem observations");
});

test("ordinary resolution caches separate compiler options and import versus require modes", () => {
  const { host, fileSystem } = admittedFixture();
  const path = "/package/tests/current.ts";
  const firstOptions = { ...options, baseUrl: root, paths: { selected: ["tests/normal.ts"] } };
  const secondOptions = { ...options, baseUrl: root, paths: { selected: ["tests/check.ts"] } };
  assert.equal(resolveImport(host, path, "selected", firstOptions).resolvedFileName, "/package/tests/normal.ts");
  assert.equal(resolveImport(host, path, "selected", secondOptions).resolvedFileName, "/package/tests/check.ts");
  assert.equal(resolveImport(host, path, "selected", firstOptions).resolvedFileName, "/package/tests/normal.ts");
  const dependency = "/package/node_modules/conditional";
  fileSystem.mkdirSync(dependency, { recursive: true });
  fileSystem.writeFileSync(`${dependency}/package.json`, JSON.stringify({ exports: { ".": { import: "./import.d.mts", require: "./require.d.cts" } } }));
  for (const name of ["import.d.mts", "require.d.cts"]) fileSystem.writeFileSync(`${dependency}/${name}`, "export declare const value: number;");
  for (const [mode, expected] of [[ts.ModuleKind.ESNext, "import.d.mts"], [ts.ModuleKind.CommonJS, "require.d.cts"], [ts.ModuleKind.ESNext, "import.d.mts"]]) {
    const source = ts.createSourceFile(path, 'import { value } from "conditional";', ts.ScriptTarget.ES2023, true);
    source.impliedNodeFormat = mode;
    const literal = source.statements[0].moduleSpecifier;
    assert.equal(host.resolveModuleNameLiterals([literal], path, undefined, options, source)[0].resolvedModule.resolvedFileName, `${dependency}/${expected}`);
  }
});

for (const definition of historicalTypeModelDefinitions) for (const currentFirst of [false, true]) {
  test(`ordinary cache cannot hide a restored ${definition.path} runtime: currentFirst=${currentFirst}`, () => {
    const { host, fileSystem } = admittedFixture();
    const caller = definition.callers[0];
    const path = join(root, caller.path);
    const current = join(dirname(path), "current.ts");
    if (currentFirst) assert.equal(resolveImport(host, current, caller.specifier), undefined);
    assert.equal(resolveImport(host, path, caller.specifier).resolvedFileName, join(root, definition.path.slice(0, -".fixture".length)));
    if (!currentFirst) assert.equal(resolveImport(host, current, caller.specifier), undefined);
    const restored = join(root, definition.absentPaths[0]);
    fileSystem.mkdirSync(dirname(restored), { recursive: true });
    fileSystem.writeFileSync(restored, "export const restored = true;");
    assert.throws(() => resolveImport(host, path, caller.specifier), /retired historical import must remain unresolved/);
  });
}

for (const currentFirst of [false, true]) {
  test(`ordinary cache cannot hide raw-memory resolution drift: currentFirst=${currentFirst}`, () => {
    const { host, fileSystem } = admittedFixture();
    const path = join(root, historicalMemoryTypeModelDefinition.caller);
    const current = join(dirname(path), "current.ts");
    const specifier = historicalMemoryTypeModelDefinition.specifier;
    const original = join(root, historicalMemoryTypeModelDefinition.resolvedPath);
    if (currentFirst) assert.equal(resolveImport(host, current, specifier).resolvedFileName, original);
    assert.equal(resolveImport(host, path, specifier).resolvedFileName, join(root, historicalMemoryTypeModelDefinition.path.slice(0, -".fixture".length)));
    if (!currentFirst) assert.equal(resolveImport(host, current, specifier).resolvedFileName, original);
    fileSystem.unlinkSync(original);
    assert.throws(() => resolveImport(host, path, specifier), /historical memory import must retain its current resolution/);
  });
}

test("source filesystem owner validation remains fresh for a cached sibling import", () => {
  const specimen = fixture();
  specimen.fileSystem.mkdirSync("/safe-fs/src", { recursive: true });
  specimen.fileSystem.mkdirSync("/safe-fs/dist", { recursive: true });
  specimen.fileSystem.writeFileSync("/safe-fs/package.json", '{"type":"module"}');
  specimen.fileSystem.writeFileSync("/safe-fs/src/core.ts", "export const value = 1;");
  specimen.fileSystem.writeFileSync("/safe-fs/dist/core.d.ts", "export declare const value: number;");
  for (const name of ["first", "second"]) specimen.fileSystem.writeFileSync(`/package/tests/${name}.ts`, 'import { value } from "fixture-core"; void value;');
  specimen.fileSystem.writeFileSync("/package/tsconfig.json", JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", types: [], noLib: true, paths: {
      "@poe-code/safe-fs/core": ["../safe-fs/src/core.ts"], "fixture-core": ["../safe-fs/dist/core.d.ts"],
    } }, files: ["tests/first.ts", "tests/second.ts"],
  }));
  const lstat = specimen.fileSystem.lstatSync.bind(specimen.fileSystem);
  let observations = 0;
  specimen.fileSystem.lstatSync = (path, ...args) => {
    if (path === "/safe-fs/dist/core.d.ts" && ++observations === 2) {
      specimen.fileSystem.unlinkSync(path);
      specimen.fileSystem.symlinkSync("/safe-fs/src/core.ts", path);
    }
    return lstat(path, ...args);
  };
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /source filesystem owner must be a canonical regular file/);
  assert.equal(observations, 2);
});

test("historical models admit exactly six pinned callers and three declaration-only texts", () => {
  const { admission, host, fileSystem, baseHost } = admittedFixture();
  assert.equal(admission.callers.size, 6);
  assert.equal(admission.models.size, 3);
  assert.equal(host.fileExists, baseHost.fileExists);
  for (const [path, caller] of admission.callers) {
    const resolved = resolveImport(host, path, caller.specifier);
    assert.equal(resolved.resolvedFileName, caller.modelFileName);
    assert.equal(resolved.extension, ts.Extension.Dmts);
    assert.equal(host.fileExists(caller.modelFileName), false);
    assert.equal(fileSystem.existsSync(caller.modelFileName), false);
    assert.equal(host.getSourceFile(path, ts.ScriptTarget.ES2023).text, caller.text);
    assert.equal(host.getSourceFile(caller.modelFileName, ts.ScriptTarget.ES2023).isDeclarationFile, true);
  }
});

test("only the authenticated lab memory import uses the compile-only raw-memory model", () => {
  const { admission, host } = admittedFixture();
  const path = join(root, "tests/commands/diff-patch-stress/gnu-revised-acceptance/lab.ts");
  const specifier = "../../../../src/fs/memory/index.js";
  const model = join(root, "scripts/historical-type-models/memory-filesystem.d.mts");
  assert.equal(resolveImport(host, path, specifier)?.resolvedFileName, model);
  assert.equal(admission.models.has(model), true);
  assert.equal(host.fileExists(model), false);
  for (const current of [path + ".new.ts", join(dirname(path), "current.ts"), path.toUpperCase()]) {
    assert.notEqual(resolveImport(host, current, specifier)?.resolvedFileName, model);
  }
  assert.notEqual(resolveImport(host, path, specifier.replace("/src/", "/src/./"))?.resolvedFileName, model);
  const original = join(root, "src/fs/memory/index.ts");
  assert.equal(resolveImport(host, join(dirname(path), "current.ts"), specifier).resolvedFileName, original);
  assert.equal(resolveImport(host, path, specifier.replace("/src/", "/src/./")).resolvedFileName, original);
  assert.equal(resolveImport(host, model, "../../src/fs/memory/index.js").resolvedFileName, original);
});

test("historical pathname methods do not inherit from the removed current constructor", () => {
  const specimen = fixture();
  specimen.fileSystem.writeFileSync(join(root, "src/fs/memory/index.ts"), "export declare function createMemoryFuseFileSystem(): { root: object };\n");
  const admission = admitHistoricalTypeModels(root, specimen.fileSystem, boundaries);
  addStandardLibrary(specimen.fileSystem);
  const compilerOptions = { ...options, target: ts.ScriptTarget.ES5, noLib: false };
  const program = ts.createProgram({ rootNames: [join(root, historicalMemoryTypeModelDefinition.caller)], options: compilerOptions,
    host: createHistoricalCompilerHost(compilerOptions, admission, specimen.baseHost) });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(join(root, "scripts/historical-type-models/memory-filesystem.d.mts"));
  const symbol = checker.getExportsOfModule(checker.getSymbolAtLocation(source)).find(symbol => symbol.name === "MemoryFileSystem");
  const memory = checker.getDeclaredTypeOfSymbol(symbol);
  for (const method of ["lstat", "readFile", "writeFile", "readdir", "mkdir", "symlink", "readlink"]) {
    assert.ok(memory.getProperty(method), `retired pathname method ${method} must not depend on current exports`);
  }
  assert.equal(memory.getProperty("root"), undefined, "historical model must not pretend to be current FUSE");
});

test("historical raw-memory lstat narrows numeric metadata without claiming current private lineage", () => {
  const specimen = admittedFixture();
  addStandardLibrary(specimen.fileSystem);
  const lab = join(root, historicalMemoryTypeModelDefinition.caller);
  const current = join(root, "src/fs/memory/index.ts");
  const compilerOptions = { ...options, target: ts.ScriptTarget.ES5, noLib: false };
  const program = ts.createProgram({ rootNames: [lab, current], options: compilerOptions,
    host: createHistoricalCompilerHost(compilerOptions, specimen.admission, specimen.baseHost) });
  const checker = program.getTypeChecker();
  const exportsOf = path => new Map(checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(path))).map(symbol => [symbol.name, symbol]));
  const modeledExports = exportsOf(join(root, "scripts/historical-type-models/memory-filesystem.d.mts"));
  const currentExports = exportsOf(current);
  const modeled = checker.getDeclaredTypeOfSymbol(modeledExports.get("MemoryFileSystem"));
  const ordinary = checker.getDeclaredTypeOfSymbol(currentExports.get("MemoryFileSystem"));
  const resultType = (owner, method) => checker.getAwaitedType(checker.getReturnTypeOfSignature(checker.getTypeOfSymbolAtLocation(owner.getProperty(method), program.getSourceFile(current)).getCallSignatures()[0]));
  const nodeKinds = owner => checker.getTypeOfSymbolAtLocation(owner.getProperty("type"), program.getSourceFile(current)).types.map(type => type.value).sort();
  assert.deepEqual(nodeKinds(resultType(modeled, "lstat")), ["directory", "file", "symlink"]);
  assert.deepEqual(nodeKinds(resultType(modeled, "stat")), ["character", "directory", "file", "symlink"]);
  assert.deepEqual(nodeKinds(resultType(ordinary, "lstat")), ["character", "directory", "file", "symlink"]);
  const filesystem = checker.getDeclaredTypeOfSymbol(currentExports.get("FileSystem"));
  assert.deepEqual(nodeKinds(resultType(filesystem, "lstat")), ["character", "directory", "file", "symlink"]);
  const device = checker.getReturnTypeOfSignature(checker.getTypeOfSymbolAtLocation(currentExports.get("createDeviceFileSystem"), program.getSourceFile(current)).getCallSignatures()[0]);
  assert.deepEqual(nodeKinds(resultType(device, "lstat")), ["character", "directory", "file", "symlink"]);
  assert.equal(checker.isTypeAssignableTo(modeled, ordinary), false, "retired structural types must not claim current private lineage");
  assert.equal(checker.isTypeAssignableTo(ordinary, modeled), false);
  assert.equal(modeled.getProperty("identity"), undefined);
  assert.equal(checker.typeToString(checker.getTypeOfSymbolAtLocation(resultType(modeled, "lstat").getProperty("mode"), program.getSourceFile(current))), "number");
  assert.deepEqual(checker.getDeclaredTypeOfSymbol(currentExports.get("FileType")).types.map(type => type.value).sort(), ["character", "directory", "file", "symlink"]);
});

test("current raw MemoryNode excludes devices while the public FileType includes character", () => {
  const memoryPath = fileURLToPath(new URL("./store.d.ts", import.meta.resolve("@poe-code/safe-fs/fs/memory")));
  const memory = ts.createSourceFile(memoryPath, fs.readFileSync(memoryPath, "utf8"), ts.ScriptTarget.Latest, true);
  const nodes = memory.statements.find(statement => ts.isTypeAliasDeclaration(statement) && statement.name.text === "MemoryNode");
  assert.ok(ts.isUnionTypeNode(nodes.type));
  const kinds = nodes.type.types.map(reference => {
    assert.ok(ts.isTypeReferenceNode(reference));
    const declaration = memory.statements.find(statement => ts.isInterfaceDeclaration(statement) && statement.name.text === reference.typeName.getText(memory));
    const property = declaration.members.find(member => ts.isPropertySignature(member) && member.name.getText(memory) === "type");
    assert.ok(ts.isLiteralTypeNode(property.type) && ts.isStringLiteral(property.type.literal));
    return property.type.literal.text;
  });
  assert.deepEqual(kinds.sort(), ["directory", "file", "symlink"]);
  const contractPath = fileURLToPath(new URL("./contracts/filesystem.d.ts", import.meta.resolve("@poe-code/safe-fs/runtime-core")));
  const contract = ts.createSourceFile(contractPath, fs.readFileSync(contractPath, "utf8"), ts.ScriptTarget.Latest, true);
  const fileType = contract.statements.find(statement => ts.isTypeAliasDeclaration(statement) && statement.name.text === "FileType");
  assert.deepEqual(fileType.type.types.map(type => type.literal.text).sort(), ["character", "directory", "file", "symlink"]);
});

test("raw-memory compatibility rejects remapped current import resolution", () => {
  const { host, fileSystem } = admittedFixture();
  const target = join(root, "src/fs/memory/index.ts");
  const replacement = join(root, "redirect/src/fs/memory/index.ts");
  fileSystem.mkdirSync(dirname(replacement), { recursive: true });
  fileSystem.renameSync(target, replacement);
  assert.throws(() => resolveImport(host, join(root, historicalMemoryTypeModelDefinition.caller), historicalMemoryTypeModelDefinition.specifier, {
    ...options, rootDirs: [root, join(root, "redirect")],
  }), /historical memory import must retain its current resolution/);
});

test("current imports cannot borrow the warmed raw-memory compatibility declaration", () => {
  const specimen = fixture();
  const currentPath = join(root, "tests/current.ts");
  specimen.fileSystem.writeFileSync(currentPath, [
    'import { MemoryFileSystem } from "../scripts/historical-type-models/memory-filesystem.mjs";',
    'import type { MemoryFileSystem as Model } from "../scripts/historical-type-models/memory-filesystem.d.mts";',
    'void MemoryFileSystem; export type Borrowed = Model;',
  ].join("\n"));
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", types: [], noLib: true },
    files: [historicalMemoryTypeModelDefinition.caller, "tests/current.ts"],
  }));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.ok(result.program.getSourceFile(join(root, "scripts/historical-type-models/memory-filesystem.d.mts")));
  const current = result.program.getSourceFile(currentPath);
  for (const declaration of current.statements.filter(ts.isImportDeclaration)) {
    assert.equal(result.program.getTypeChecker().getSymbolAtLocation(declaration.moduleSpecifier), undefined);
    assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 2307 && diagnostic.file === current && diagnostic.start === declaration.moduleSpecifier.getStart(current)));
  }
});

test("all historical models contain only exported declarations and admitted type imports", () => {
  const { fileSystem } = fixture();
  const definitions = [...historicalTypeModelDefinitions, historicalMemoryTypeModelDefinition, historicalPruningTypeModelDefinition,
    historicalPruningConsumerTypeModelDefinition, historicalWebDavTypeModelDefinition, historicalFacadeTypeModelDefinition];
  const typeImports = new Set(["@poe-code/safe-fs/runtime-core", "../../src/fs/memory/index.js", "../../src/fs/s3/index.js",
    "../../src/fs/webdav/index.js", "./memory-filesystem.mjs", "../../src/shell/index.js", "../../src/contracts/index.js",
    "../../src/commands/diff-patch/shared.js", "../../tests/commands/diff-patch/helpers.js", "../../tests/commands/diff-patch-stress/safety/helpers.js"]);
  for (const definition of definitions) {
    const path = join(root, definition.path);
    const source = ts.createSourceFile(path.slice(0, -".fixture".length), fileSystem.readFileSync(path, "utf8"), ts.ScriptTarget.ES2023, true);
    assert.equal(source.isDeclarationFile, true);
    assert.deepEqual(source.parseDiagnostics, []);
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        assert.equal(statement.importClause.isTypeOnly, true);
        assert.ok(typeImports.has(statement.moduleSpecifier.text));
        continue;
      }
      if (ts.isExportDeclaration(statement)) {
        if (statement.moduleSpecifier) assert.ok(["./memory-filesystem.mjs", "../../src/index.js"].includes(statement.moduleSpecifier.text));
        else assert.equal(statement.isTypeOnly, true);
        continue;
      }
      assert.ok(ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isVariableStatement(statement));
      assert.ok(statement.modifiers.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword));
    }
    const inspect = node => {
      assert.notEqual(node.kind, ts.SyntaxKind.AnyKeyword);
      assert.equal(ts.isModuleDeclaration(node), false);
      if (ts.isFunctionDeclaration(node) || ts.isConstructorDeclaration(node)) assert.equal(node.body, undefined);
      if (ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)) assert.equal(node.initializer, undefined);
      ts.forEachChild(node, inspect);
    };
    inspect(source);
  }
});

test("historical model dependencies fail closed instead of resolving a missing declaration as any", () => {
  const { admission, host } = admittedFixture();
  const path = join(root, historicalPruningTypeModelDefinition.path.slice(0, -".fixture".length));
  admission.models.set(path, readRegularInput(packageRoot, historicalPruningTypeModelDefinition.path, historicalPruningTypeModelDefinition.bytes).toString());
  const memory = join(root, historicalMemoryTypeModelDefinition.path.slice(0, -".fixture".length));
  assert.equal(resolveImport(host, path, "./memory-filesystem.mjs").resolvedFileName, memory);
  admission.models.delete(memory);
  assert.throws(() => resolveImport(host, path, "./memory-filesystem.mjs"), /historical model dependency must be admitted/);
});

test("admission uses the existing guarded read capability with exact per-input bounds", () => {
  const { fileSystem } = fixture();
  const reads = [];
  fileSystem.readAdmittedInput = (path, maximum) => {
    reads.push([path, maximum]);
    return fileSystem.readFileSync(path);
  };
  admitHistoricalTypeModels(root, fileSystem, boundaries);
  assert.deepEqual(reads, [...historicalTypeModelDefinitions.flatMap(definition => [definition, ...definition.callers].map(input => [join(root, input.path), input.bytes])), [join(root, historicalMemoryTypeModelDefinition.path), historicalMemoryTypeModelDefinition.bytes]]);
});

test("a dangling symlink at a retired runtime name is not treated as absence", () => {
  const { fileSystem } = fixture();
  const path = join(root, historicalTypeModelDefinitions[0].absentPaths[0]);
  fileSystem.mkdirSync(dirname(path), { recursive: true });
  fileSystem.symlinkSync("/does-not-exist", path);
  assert.equal(fileSystem.existsSync(path), false);
  assert.throws(() => admitHistoricalTypeModels(root, fileSystem, boundaries), /must remain absent/);
});

test("new, sibling, aliased, case-aliased and direct imports cannot borrow a warmed historical resolution", () => {
  const { admission, host } = admittedFixture();
  for (const [path, caller] of admission.callers) {
    assert.ok(resolveImport(host, path, caller.specifier));
    assert.equal(resolveImport(host, path + ".new.ts", caller.specifier), undefined);
    assert.equal(resolveImport(host, path.toUpperCase(), caller.specifier), undefined);
    assert.equal(resolveImport(host, path, caller.specifier.replace("/", "/./")), undefined);
    assert.equal(resolveImport(host, "/package/tests/current.ts", caller.modelFileName), undefined);
    assert.equal(resolveImport(host, path, "./" + relative(join(path, ".."), caller.modelFileName)), undefined);
  }
  assert.equal(resolveImport(host, "/package/tests/current.ts", "./normal.js").resolvedFileName, "/package/tests/normal.ts");
});

test("cached authenticated caller bytes are the bytes parsed by the compiler", () => {
  const { admission, host, fileSystem } = admittedFixture();
  const [path, caller] = admission.callers.entries().next().value;
  fileSystem.writeFileSync(path, "changed after admission");
  assert.equal(host.getSourceFile(path, ts.ScriptTarget.ES2023).text, caller.text);
});

for (const definition of [...historicalTypeModelDefinitions, historicalMemoryTypeModelDefinition]) {
  for (const input of [definition, ...definition.callers ?? []]) {
    test(`historical admission refuses hash drift: ${input.path}`, () => {
      const { fileSystem } = fixture();
      const bytes = fileSystem.readFileSync(join(root, input.path));
      bytes[0] ^= 1;
      fileSystem.writeFileSync(join(root, input.path), bytes);
      assert.throws(() => admitHistoricalTypeModels(root, fileSystem, boundaries), /hash changed/);
    });
  }
  for (const path of definition.absentPaths) {
    test(`historical admission refuses restored runtime or shadow declaration: ${path}`, () => {
      const { fileSystem } = fixture();
      fileSystem.mkdirSync(join(root, path, ".."), { recursive: true });
      fileSystem.writeFileSync(join(root, path), "export {};\n");
      assert.throws(() => admitHistoricalTypeModels(root, fileSystem, boundaries), /must remain absent/);
    });
  }
}

test("held, oversized and symlink inputs fail before payload reads", () => {
  const input = historicalTypeModelDefinitions[0];
  for (const kind of ["held", "oversized", "symlink"]) {
    const { fileSystem } = fixture();
    let selectedBoundaries = boundaries;
    if (kind === "held") selectedBoundaries = { ...boundaries, heldEvidenceDirectories: ["scripts/historical-type-models"] };
    if (kind === "oversized") fileSystem.writeFileSync(join(root, input.path), Buffer.alloc(input.bytes + 1));
    if (kind === "symlink") {
      fileSystem.renameSync(join(root, input.path), join(root, input.path + ".target"));
      fileSystem.symlinkSync(join(root, input.path + ".target"), join(root, input.path));
    }
    const read = fileSystem.readFileSync;
    fileSystem.readFileSync = (path, ...args) => {
      assert.notEqual(path, join(root, input.path), "inadmissible input payload was read");
      return read(path, ...args);
    };
    assert.throws(() => admitHistoricalTypeModels(root, fileSystem, selectedBoundaries), /held type-input|unadmitted type-input/);
  }
});

test("source driver preserves config roots/options, noEmit and unrelated strict diagnostics", () => {
  const specimen = fixture();
  const baseline = ts.getParsedCommandLineOfConfigFile(join(root, "tsconfig.json"), { noEmit: true }, { ...specimen.system, onUnRecoverableConfigFileDiagnostic: diagnostic => assert.fail(String(diagnostic.code)) });
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.deepEqual(result.program.getRootFileNames(), baseline.fileNames);
  assert.deepEqual(result.program.getCompilerOptions(), baseline.options);
  assert.equal(result.program.getCompilerOptions().noEmit, true);
  assert.equal(result.status, 1);
  for (const code of [2322, 7006]) assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === code), `missing strict diagnostic TS${code}`);
  assert.equal(result.program.getSourceFiles().some(source => source.fileName.endsWith(".fixture")), false);
});

test("a valid tiny source passes with real standard declarations and cannot emit", () => {
  const specimen = fixture();
  addStandardLibrary(specimen.fileSystem);
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), 'export const checked: string = "valid";\n');
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, module: "NodeNext", types: [] }, files: ["tests/check.ts"] }));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.equal(result.status, 0, ts.formatDiagnostics(result.diagnostics, specimen.baseHost));
  assert.deepEqual(result.diagnostics, []);
  result.program.emit(undefined, () => assert.fail("noEmit program attempted output"));
});

test("source driver retains config diagnostics without filtering", () => {
  const specimen = fixture();
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true,"unknownOption605":true},"files":["tests/check.ts"]}');
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.equal(result.status, 1);
  assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 5023));
});

test("real compiler resolves all six authentic edges but not a same-directory current import", context => {
  const specimen = fixture();
  const callerPaths = historicalTypeModelDefinitions.flatMap(definition => definition.callers.map(caller => caller.path));
  const currentPath = "tests/stress/harness-timing-20260827/current.ts";
  specimen.fileSystem.writeFileSync(join(root, currentPath), 'import { nativeDelivery } from "./native-delivery.js";\nvoid nativeDelivery;\n');
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], noLib: true, skipLibCheck: true },
    files: [...callerPaths, currentPath],
  }));
  const baseline = ts.createProgram({ rootNames: callerPaths.map(path => join(root, path)), options, host: specimen.baseHost });
  const baselineDiagnostics = ts.getPreEmitDiagnostics(baseline);
  for (const definition of historicalTypeModelDefinitions) {
    for (const caller of definition.callers) {
      const source = baseline.getSourceFile(join(root, caller.path));
      const declaration = source.statements.find(statement => ts.isImportDeclaration(statement) && statement.moduleSpecifier.text === caller.specifier);
      assert.ok(baselineDiagnostics.some(diagnostic => diagnostic.code === 2307 && diagnostic.file === source && diagnostic.start === declaration.moduleSpecifier.getStart(source)), `baseline did not reject retired edge: ${caller.path}`);
    }
  }
  context.diagnostic("ordinary compiler baseline: all six retired edges produce TS2307; full diagnostic set retained");
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  for (const definition of historicalTypeModelDefinitions) {
    for (const caller of definition.callers) {
      const source = result.program.getSourceFile(join(root, caller.path));
      const declaration = source.statements.find(statement => ts.isImportDeclaration(statement) && statement.moduleSpecifier.text === caller.specifier);
      assert.ok(result.program.getTypeChecker().getSymbolAtLocation(declaration.moduleSpecifier), `unresolved authentic edge: ${caller.path}`);
    }
  }
  assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 2307 && diagnostic.file.fileName === join(root, currentPath)));
  assert.equal(result.program.getSourceFiles().filter(source => source.fileName.endsWith("/gnu-oracle.d.mts") || source.fileName.endsWith("/native-delivery.d.mts")).length, 2);
  assert.equal(result.status, 1);
});

test("retired resolution cannot be replaced through ordinary TypeScript path mapping", () => {
  const { admission, host, fileSystem } = admittedFixture();
  const [path, caller] = admission.callers.entries().next().value;
  const replacement = join(root, "redirect/gnu-target/oracle.ts");
  fileSystem.mkdirSync(dirname(replacement), { recursive: true });
  fileSystem.writeFileSync(replacement, "export const oraclePath = 1;\n");
  assert.throws(() => resolveImport(host, path, caller.specifier, {
    ...options,
    baseUrl: root,
    rootDirs: [join(root, "tests/commands/diff-patch-stress"), join(root, "redirect")],
  }), /retired historical import must remain unresolved/);
});

test("current direct imports cannot use a virtual module already loaded for a historical caller", () => {
  const specimen = fixture();
  const historicalPath = historicalTypeModelDefinitions[1].callers[0].path;
  const currentPath = "tests/current.ts";
  specimen.fileSystem.writeFileSync(join(root, currentPath), [
    'import { nativeDelivery } from "../scripts/historical-type-models/native-delivery.mjs";',
    'import type { NativeOptions } from "../scripts/historical-type-models/native-delivery.d.mts";',
    'void nativeDelivery; export type Options = NativeOptions;',
  ].join("\n"));
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], noLib: true, skipLibCheck: true },
    files: [historicalPath, currentPath],
  }));
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  const currentSource = result.program.getSourceFile(join(root, currentPath));
  const checker = result.program.getTypeChecker();
  assert.ok(result.program.getSourceFile(join(root, "scripts/historical-type-models/native-delivery.d.mts")));
  for (const declaration of currentSource.statements.filter(ts.isImportDeclaration)) {
    assert.equal(checker.getSymbolAtLocation(declaration.moduleSpecifier), undefined);
    assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 2307 && diagnostic.file === currentSource && diagnostic.start === declaration.moduleSpecifier.getStart(currentSource)));
  }
});

for (const reference of [
  "../scripts/historical-type-models/memory-filesystem.d.mts",
  "../scripts/historical-type-models/native-delivery.d.mts",
  "../scripts/historical-type-models/../historical-type-models/native-delivery.d.mts",
  "..\\scripts\\historical-type-models\\native-delivery.d.mts",
  "../scripts\\historical-type-models/native-delivery.d.mts",
]) {
  test(`current triple-slash references cannot bypass exact-edge admission: ${reference}`, () => {
    const specimen = fixture();
    const historicalPath = historicalTypeModelDefinitions[1].callers[0].path;
    specimen.fileSystem.writeFileSync(join(root, "tests/current.ts"), `/// <reference path="${reference}" />\nexport {};\n`);
    specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true, module: "NodeNext", types: [], noLib: true },
      files: [historicalPath, "tests/current.ts"],
    }));
    assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical model cannot be referenced directly/);
  });
}

for (const model of ["native-delivery", "memory-filesystem"]) test(`explicit ${model} model roots are rejected, not appended to or removed from config membership`, () => {
  const specimen = fixture();
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", types: [], noLib: true },
    files: ["tests/check.ts", `scripts/historical-type-models/${model}.d.mts`],
  }));
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /historical model cannot be a source root/);
});

test("ordinary triple-slash file references still use the unchanged compiler host", () => {
  const specimen = fixture();
  specimen.fileSystem.writeFileSync(join(root, "tests/ordinary.d.ts"), "export interface Ordinary { value: string; }\n");
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), '/// <reference path="./ordinary.d.ts" />\nexport const checked = 1;\n');
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.ok(result.program.getSourceFile(join(root, "tests/ordinary.d.ts")));
  assert.equal(result.diagnostics.some(diagnostic => diagnostic.code === 6053), false);
  assert.deepEqual(result.program.getRootFileNames(), [join(root, "tests/check.ts")]);
});

for (const [name, directory] of [["safe-bash-command-example", "safe-bash-command-example"], ["@poe-code/pdf-ast", "pdf-ast"], ["@poe-code/audio-ast", "audio-ast"], ["@poe-code/ts-ast", "ts-ast"]]) for (const sourceDependencies of [false, true]) test(`private dependency ${name} checks ${sourceDependencies ? "source" : "built declarations"} without changing runtime aliases or strict caller diagnostics`, () => {
  const specimen = fixture();
  addStandardLibrary(specimen.fileSystem);
  specimen.fileSystem.mkdirSync(`/${directory}/src`, { recursive: true });
  specimen.fileSystem.mkdirSync(`/${directory}/dist`, { recursive: true });
  specimen.fileSystem.writeFileSync(`/${directory}/package.json`, JSON.stringify({ name, private: true, version: "1.0.0", type: "module", exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } }));
  specimen.fileSystem.writeFileSync(`/${directory}/src/index.ts`, "export interface Options { value?: string; }\nexport function run(value): string { return value; }\n");
  specimen.fileSystem.writeFileSync(`/${directory}/dist/index.d.ts`, "export interface Options { value?: string; }\nexport declare function run(value: string): string;\n");
  specimen.fileSystem.writeFileSync("/package/package.json", JSON.stringify({ type: "module", devDependencies: { [name]: "*" }, poeCode: { integration: { privateWorkspaces: { [name]: { version: "1.0.0" } } } } }));
  const config = {
    compilerOptions: { strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, module: "NodeNext", target: "ES2023", types: [], skipLibCheck: true,
      paths: { [name]: [`../${directory}/src/index.ts`], "fixture-alias": [`../${directory}/src/index.ts`] } },
    files: ["tests/check.ts"],
  };
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config));
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), `import { run, type Options } from "${name}";\nimport { run as alias } from "fixture-alias";\nalias("value");\nexport const options: Options = { value: undefined };\nexport const indexed: string = [run("value")][0];\n`);
  const result = checkHistoricalSources(root, { ...specimen, boundaries, sourceDependencies });
  assert.equal(Boolean(result.program.getSourceFile(`/${directory}/dist/index.d.ts`)), !sourceDependencies);
  assert.equal(Boolean(result.program.getSourceFile(`/${directory}/src/index.ts`)), sourceDependencies);
  assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.code).sort(), sourceDependencies ? [2322, 2375, 7006] : [2322, 2375]);
  assert.deepEqual(JSON.parse(specimen.fileSystem.readFileSync(join(root, "tsconfig.json"), "utf8")), config);
});

for (const name of ["@poe-code/other", "@other/pdf-ast"]) test(`private declarations reject an unadmitted scoped directory: ${name}`, () => {
  const specimen = fixture();
  specimen.fileSystem.writeFileSync(join(root, "package.json"), JSON.stringify({
    devDependencies: { [name]: "*" },
    poeCode: { integration: { privateWorkspaces: { [name]: { version: "1.0.0" } } } },
  }));
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /private workspace name must be a literal directory/);
});

test("the admitted PDF directory still requires exact package identity", () => {
  const specimen = fixture();
  specimen.fileSystem.writeFileSync(join(root, "package.json"), JSON.stringify({
    devDependencies: { "@poe-code/pdf-ast": "*" },
    poeCode: { integration: { privateWorkspaces: { "@poe-code/pdf-ast": { version: "1.0.0" } } } },
  }));
  specimen.fileSystem.mkdirSync("/pdf-ast", { recursive: true });
  specimen.fileSystem.writeFileSync("/pdf-ast/package.json", JSON.stringify({ name: "@other/pdf-ast", private: true, type: "module", version: "1.0.0" }));
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /private workspace identity/);
});

test("source checking consumes built engine declarations without changing runtime aliases or strict caller diagnostics", () => {
  const specimen = fixture();
  addStandardLibrary(specimen.fileSystem);
  specimen.fileSystem.mkdirSync("/safe-js/dist", { recursive: true });
  specimen.fileSystem.mkdirSync("/safe-js/src", { recursive: true });
  specimen.fileSystem.writeFileSync("/safe-js/package.json", '{"type":"module"}');
  specimen.fileSystem.writeFileSync("/safe-js/src/index.ts", "export function run(value) { return value; }\n");
  specimen.fileSystem.writeFileSync("/safe-js/dist/index.d.ts", "export interface EngineOptions { value?: string; }\nexport declare function run(value: string): string;\n");
  specimen.fileSystem.writeFileSync("/package/src/filesystem.ts", "export const filesystem = 1;\n");
  const config = {
    compilerOptions: { strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, module: "NodeNext", target: "ES2023", types: [], skipLibCheck: true,
      paths: { "@poe-code/safe-js": ["../safe-js/src/index.ts"], "fixture-fs": ["./src/filesystem.ts"] } },
    files: ["tests/check.ts"],
  };
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config));
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), 'import { run, type EngineOptions } from "@poe-code/safe-js";\nimport { filesystem } from "fixture-fs";\nexport const options: EngineOptions = { value: undefined };\nexport const indexed: string = [run(String(filesystem))][0];\n');
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.ok(result.program.getSourceFile("/safe-js/dist/index.d.ts"));
  assert.equal(result.program.getSourceFile("/safe-js/src/index.ts"), undefined);
  assert.ok(result.program.getSourceFile("/package/src/filesystem.ts"));
  assert.equal(result.program.getCompilerOptions().exactOptionalPropertyTypes, true);
  assert.equal(result.program.getCompilerOptions().noUncheckedIndexedAccess, true);
  assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.code), [2375, 2322]);
  assert.deepEqual(JSON.parse(specimen.fileSystem.readFileSync(join(root, "tsconfig.json"), "utf8")), config);
});

function privateWorkspaceFixture() {
  const specimen = fixture();
  addStandardLibrary(specimen.fileSystem);
  const config = {
    compilerOptions: { strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, module: "NodeNext", target: "ES2023", types: [], skipLibCheck: true,
      paths: {
        "safe-bash-contracts": ["../safe-bash-contracts/src/index.ts"],
        "safe-bash-contracts/value": ["../safe-bash-contracts/src/value.ts"],
        "safe-bash-contracts/*": ["../safe-bash-contracts/src/*"],
        "safe-bash-command-fixture/adapter": ["../safe-bash-command-fixture/src/adapter.ts"],
        "safe-bash-command-fixture/*": ["../safe-bash-command-fixture/src/*"],
      } },
    files: ["tests/check.ts"],
  };
  const workspaces = {
    "safe-bash-contracts": { ".": "index", "./value": "value" },
    "safe-bash-command-fixture": { "./adapter": "adapter" },
  };
  specimen.fileSystem.writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module",
    devDependencies: Object.fromEntries(Object.keys(workspaces).map(name => [name, "*"])),
    poeCode: { integration: { privateWorkspaces: Object.fromEntries(Object.keys(workspaces).map(name => [name, { version: "1.0.0" }])) } },
  }));
  for (const [name, routes] of Object.entries(workspaces)) {
    for (const directory of ["src", "dist"]) specimen.fileSystem.mkdirSync(`/${name}/${directory}`, { recursive: true });
    specimen.fileSystem.writeFileSync(`/${name}/package.json`, JSON.stringify({ name, private: true, version: "1.0.0", type: "module",
      exports: Object.fromEntries(Object.entries(routes).map(([route, file]) => [route, { types: `./dist/${file}.d.ts`, import: `./dist/${file}.js` }])),
    }));
  }
  for (const [path, source] of Object.entries({
    "/safe-bash-contracts/src/index.ts": 'export { Value } from "./value.js";\n',
    "/safe-bash-contracts/src/value.ts": "export class Value { private identity = 1; }\n",
    "/safe-bash-contracts/dist/index.d.ts": 'export { Value } from "./value.js";\n',
    "/safe-bash-contracts/dist/value.d.ts": "export declare class Value { private identity; }\n",
    "/safe-bash-command-fixture/src/adapter.ts": 'export function run(value: import("../../safe-bash-contracts/dist/value.js").Value, options?: { limit?: number }): string { return String(value) + String(options); }\n',
    "/safe-bash-command-fixture/src/internal.ts": "export const internal = 1;\n",
    "/safe-bash-command-fixture/dist/adapter.d.ts": 'export declare function run(value: import("../../safe-bash-contracts/dist/value.js").Value, options?: { limit?: number }): string;\n',
  })) specimen.fileSystem.writeFileSync(path, source);
  const caller = 'import { Value } from "safe-bash-contracts";\nimport type { Value as NestedValue } from "safe-bash-contracts/value";\nimport { run } from "safe-bash-command-fixture/adapter";\nconst value: NestedValue = new Value();\nrun(value);\n';
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), caller);
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config));
  return { ...specimen, tsconfig: config, caller };
}

test("private workspace export declarations share one nominal owner without changing runtime aliases", () => {
  const specimen = privateWorkspaceFixture();
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.equal(result.status, 0, ts.formatDiagnostics(result.diagnostics, specimen.baseHost));
  assert.deepEqual(result.program.getRootFileNames(), [join(root, "tests/check.ts")]);
  assert.ok(result.program.getSourceFile("/safe-bash-contracts/dist/value.d.ts"));
  assert.ok(result.program.getSourceFile("/safe-bash-command-fixture/dist/adapter.d.ts"));
  assert.equal(result.program.getSourceFiles().some(source => source.fileName.includes("/src/")), false);
  assert.deepEqual(JSON.parse(specimen.fileSystem.readFileSync(join(root, "tsconfig.json"), "utf8")), specimen.tsconfig);
});

for (const count of [0, 33, 128, 129]) for (const config of ["tsconfig.json", "tests/commands/table-text-stress/shared-stdin-review/tsconfig.consumer.json"]) {
  test(`private declarations retain a bounded explicit export graph: ${count} routes, ${config}`, () => {
    const specimen = privateWorkspaceFixture();
    const manifestPath = "/safe-bash-command-fixture/package.json";
    const manifest = JSON.parse(specimen.fileSystem.readFileSync(manifestPath, "utf8"));
    manifest.exports = Object.fromEntries(Array.from({ length: count }, (_, index) => [index === 0 ? "./adapter" : `./controller-${index}`,
      { types: "./dist/adapter.d.ts", import: "./dist/adapter.js" }]));
    specimen.fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
    if (config !== "tsconfig.json") {
      specimen.fileSystem.mkdirSync(dirname(join(root, config)), { recursive: true });
      specimen.fileSystem.writeFileSync(join(root, config), JSON.stringify({ extends: "../../../../tsconfig.json" }));
    }
    if (count === 0 || count > 128) {
      assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries, config }), { message: "private workspace has bounded explicit exports" });
      return;
    }
    const result = checkHistoricalSources(root, { ...specimen, boundaries, config });
    assert.equal(result.status, 0, ts.formatDiagnostics(result.diagnostics, specimen.baseHost));
    const paths = result.program.getCompilerOptions().paths;
    assert.equal(Object.keys(paths).length, count + 2);
    for (const route of Object.keys(manifest.exports)) {
      assert.deepEqual(paths[`safe-bash-command-fixture${route.slice(1)}`], ["/safe-bash-command-fixture/dist/adapter.d.ts"]);
    }
    assert.equal(result.program.getSourceFiles().some(source => source.fileName.includes("/src/")), false);
  });
}

for (const [route, types, message] of [
  ["outside", "./dist/adapter.d.ts", "private export route must be relative"],
  ["./*", "./dist/adapter.d.ts", "nonliteral input path: *"],
  ["./../outside", "./dist/adapter.d.ts", "nonliteral input path: ../outside"],
  ["./last", "./src/adapter.d.ts", "private workspace declarations must remain below dist"],
  ["./last", "./dist/../src/adapter.d.ts", "nonliteral input path: dist/../src/adapter.d.ts"],
  ["./last", "./dist/*.d.ts", "nonliteral input path: dist/*.d.ts"],
]) test(`larger private export graphs still reject invalid route or declaration: ${route}, ${types}`, () => {
  const specimen = privateWorkspaceFixture();
  const manifestPath = "/safe-bash-command-fixture/package.json";
  const manifest = JSON.parse(specimen.fileSystem.readFileSync(manifestPath, "utf8"));
  manifest.exports = Object.fromEntries(Array.from({ length: 127 }, (_, index) => [`./controller-${index}`,
    { types: "./dist/adapter.d.ts", import: "./dist/adapter.js" }]));
  manifest.exports[route] = { types, import: "./dist/adapter.js" };
  specimen.fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), { message });
});

for (const portable of [false, true]) test(`private declaration selection honors conditional types for portable=${portable}`, () => {
  const specimen = privateWorkspaceFixture();
  const manifestPath = "/safe-bash-command-fixture/package.json";
  const manifest = JSON.parse(specimen.fileSystem.readFileSync(manifestPath, "utf8"));
  manifest.exports["./adapter"] = {
    types: { workerd: "./dist/adapter.browser.d.ts", default: "./dist/adapter.d.ts" },
    workerd: "./dist/adapter.browser.js", import: "./dist/adapter.js",
  };
  specimen.fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
  specimen.fileSystem.writeFileSync("/safe-bash-command-fixture/dist/adapter.browser.d.ts",
    specimen.fileSystem.readFileSync("/safe-bash-command-fixture/dist/adapter.d.ts"));
  if (portable) {
    specimen.tsconfig.compilerOptions.customConditions = ["workerd"];
    specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify(specimen.tsconfig));
  }
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.equal(result.status, 0, ts.formatDiagnostics(result.diagnostics, specimen.baseHost));
  assert.ok(result.program.getSourceFile(`/safe-bash-command-fixture/dist/adapter${portable ? ".browser" : ""}.d.ts`));
});

test("private declaration boundaries retain strict callers and reject unexported source wildcard imports", () => {
  const specimen = privateWorkspaceFixture();
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), specimen.caller + 'run(value, { limit: undefined });\nconst indexed: string = ["value"][0];\nimport { internal } from "safe-bash-command-fixture/internal.js";\n');
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.code), [2379, 2322, 2307]);
  assert.equal(result.program.getCompilerOptions().exactOptionalPropertyTypes, true);
  assert.equal(result.program.getCompilerOptions().noUncheckedIndexedAccess, true);
  assert.equal(result.program.getCompilerOptions().noEmit, true);
  assert.equal(result.program.getSourceFile("/safe-bash-command-fixture/src/internal.ts"), undefined);
});

for (const graph of ["workspace-package", "root-rewritten"]) test(`source filesystem ownership stays coherent with ${graph} engine declarations`, () => {
  const specimen = fixture();
  addStandardLibrary(specimen.fileSystem);
  specimen.fileSystem.mkdirSync("/safe-js/dist", { recursive: true });
  specimen.fileSystem.mkdirSync("/safe-fs/src/contracts", { recursive: true });
  specimen.fileSystem.mkdirSync("/safe-fs/dist/contracts", { recursive: true });
  for (const directory of ["safe-js", "safe-fs"]) specimen.fileSystem.writeFileSync(`/${directory}/package.json`, '{"type":"module"}');
  specimen.fileSystem.writeFileSync("/safe-fs/src/contracts/object.ts", "export class BytePath { private identity = 1; }\n");
  specimen.fileSystem.writeFileSync("/safe-fs/dist/contracts/object.d.ts", "export declare class BytePath { private identity; }\n");
  for (const name of ["core", "index", "xml"]) {
    const source = 'export { BytePath } from "./contracts/object.js";\n';
    specimen.fileSystem.writeFileSync(`/safe-fs/src/${name}.ts`, source);
    specimen.fileSystem.writeFileSync(`/safe-fs/dist/${name}.d.ts`, source);
  }
  const imports = graph === "workspace-package" ? ['@poe-code/safe-fs/core'] : ["../../safe-fs/dist/core.js", "../../safe-fs/dist/index.js", "../../safe-fs/dist/xml.js", "../../safe-fs/dist/contracts/object.js"];
  specimen.fileSystem.writeFileSync("/safe-js/dist/index.d.ts", imports.map((specifier, index) => `export declare function accept${index}(path: import(${JSON.stringify(specifier)}).BytePath): void;`).join("\n"));
  const paths = { "@poe-code/safe-js": ["../safe-js/src/index.ts"], "@poe-code/safe-fs/core": ["../safe-fs/src/core.ts"] };
  const config = { compilerOptions: { strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, module: "NodeNext", target: "ES2023", types: [], skipLibCheck: true, paths }, files: ["tests/check.ts"] };
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config));
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), `import * as engine from "@poe-code/safe-js";\nimport { BytePath } from "@poe-code/safe-fs/core";\n${imports.map((_, index) => `engine.accept${index}(new BytePath());`).join("\n")}\n`);
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.equal(result.status, 0, ts.formatDiagnostics(result.diagnostics, { getCanonicalFileName: value => value, getCurrentDirectory: () => root, getNewLine: () => "\n" }));
  assert.deepEqual(result.program.getRootFileNames(), [join(root, "tests/check.ts")]);
  assert.equal(result.program.getCompilerOptions().exactOptionalPropertyTypes, true);
  assert.equal(result.program.getCompilerOptions().noUncheckedIndexedAccess, true);
  for (const name of ["core", "index", "xml", "contracts/object"]) assert.equal(result.program.getSourceFile(`/safe-fs/dist/${name}.d.ts`), undefined);
  assert.deepEqual(JSON.parse(specimen.fileSystem.readFileSync(join(root, "tsconfig.json"), "utf8")), config);
});

test("source inode identities remain compatible with rewritten dependency declarations", () => {
  const specimen = fixture();
  addStandardLibrary(specimen.fileSystem);
  specimen.fileSystem.mkdirSync("/safe-js/dist", { recursive: true });
  for (const directory of ["src", "dist"]) {
    specimen.fileSystem.mkdirSync(`/safe-fs/${directory}/contracts`, { recursive: true });
    specimen.fileSystem.writeFileSync(`/safe-fs/${directory}/contracts/fuse.${directory === "src" ? "ts" : "d.ts"}`,
      "declare const inodeBrand: unique symbol; export type FuseInode = { readonly [inodeBrand]: true };\n");
  }
  for (const directory of ["safe-js", "safe-fs"]) specimen.fileSystem.writeFileSync(`/${directory}/package.json`, '{"type":"module"}');
  specimen.fileSystem.writeFileSync("/safe-fs/src/core.ts", 'export type { FuseInode } from "./contracts/fuse.js";\n');
  specimen.fileSystem.writeFileSync("/safe-js/dist/index.d.ts", 'export declare function accept(inode: import("../../safe-fs/dist/contracts/fuse.js").FuseInode): void;\n');
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2023", types: [], paths: {
      "@poe-code/safe-js": ["../safe-js/src/index.ts"], "@poe-code/safe-fs/core": ["../safe-fs/src/core.ts"],
    } }, files: ["tests/check.ts"],
  }));
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), 'import { accept } from "@poe-code/safe-js";\nimport type { FuseInode } from "@poe-code/safe-fs/core";\ndeclare const inode: FuseInode;\naccept(inode);\n');
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.equal(result.status, 0, ts.formatDiagnostics(result.diagnostics, { getCanonicalFileName: value => value, getCurrentDirectory: () => root, getNewLine: () => "\n" }));
});

for (const [sourceDependencies, compilerTimeout] of [[false, 3600000], [true, 180000]]) test(`maintained reporting preserves failure routing and compiler policy with source dependencies ${sourceDependencies}`, () => {
  const text = readRegularInput(packageRoot, "scripts/typecheck.mjs", 20000, fs, actualBoundaries).toString("utf8");
  const source = ts.createSourceFile("typecheck.mjs", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = source.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .find(variable => ts.isIdentifier(variable.name) && variable.name.text === "compile");
  assert.ok(declaration?.initializer);
  const classification = "historical models: six authenticated compile-only caller edges; no runtime availability or qualification\n";
  for (const status of [0, 1]) {
    for (const label of ["source-and-tests", "historical-build-first-consumer", "negative-consumer", "resolution-consumer"]) {
      const stdout = [], stderr = [], messages = [], phases = [], launches = [];
      const compile = new Script(`(${declaration.initializer.getText(source)})`).runInNewContext({
        assert, root, compiler: "/tsc", historicalCompiler: "/historical-models", sourceDependencies, compilerTimeout,
        report: { phases }, console: { log: message => messages.push(message) },
        process: { execPath: "/node", env: {}, stdout: { write: value => stdout.push(value) }, stderr: { write: value => stderr.push(value) } },
        spawnSync: (...args) => {
          launches.push(args);
          return { status, signal: null, error: undefined, stdout: classification, stderr: "compiler stderr\n" };
        },
      });
      const record = compile(label, ["--noEmit"]);
      const ordinaryFailure = status !== 0 && !label.startsWith("negative-") && !label.startsWith("resolution-");
      assert.deepEqual(stdout, ordinaryFailure || (status === 0 && label === "source-and-tests") ? [classification] : [], `${label} status ${status} stdout`);
      assert.deepEqual(stderr, ordinaryFailure ? ["compiler stderr\n"] : [], `${label} status ${status} stderr`);
      assert.deepEqual(messages, label.startsWith("resolution-") ? [] : [`typecheck: ${label}: exit ${status}`]);
      assert.equal(record.label, phases[0].label);
      assert.equal(record.status, phases[0].status);
      assert.equal(record.stdout, classification);
      assert.equal(launches[0][1][0], ["source-and-tests", "historical-build-first-consumer"].includes(label) ? "/historical-models" : "/tsc");
      assert.equal(launches[0][2].timeout, compilerTimeout);
      assert.equal(launches[0][1].includes("--source-dependencies"), sourceDependencies && ["source-and-tests", "historical-build-first-consumer"].includes(label));
    }
  }
});

test("resolution validation receives the full trace and late diagnostics remain visible", () => {
  const text = readRegularInput(packageRoot, "scripts/typecheck.mjs", 20000, fs, actualBoundaries).toString("utf8");
  const source = ts.createSourceFile("typecheck.mjs", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = source.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .find(variable => ts.isIdentifier(variable.name) && variable.name.text === "compile");
  const diagnostic = "consumer.ts(1,1): error TS2307: Cannot find module 'missing'.\n";
  const trace = "Resolving module 'dependency'.\n".repeat(3000) + "Module resolved outside the candidate.\n";
  for (const status of [0, 2]) {
    const stdout = [], phases = [];
    const raw = trace + (status === 0 ? "" : diagnostic);
    const compile = new Script(`(${declaration.initializer.getText(source)})`).runInNewContext({
      root, compiler: "/tsc", historicalCompiler: "/historical-models", compilerTimeout: 180000, sourceDependencies: false,
      report: { phases }, console: { log() {} },
      process: { execPath: "/node", env: {}, stdout: { write: value => stdout.push(value) }, stderr: { write() {} } },
      spawnSync: () => ({ status, signal: null, stdout: raw, stderr: "" }),
    });
    const result = compile("consumer-public", ["--noEmit", "--traceResolution"]);
    assert.equal(result.stdout, raw, "resolution admission must inspect the whole trace");
    assert.ok(phases[0].stdout.length < raw.length, "stored report remains bounded");
    assert.match(phases[0].stdout, /truncated/);
    assert.deepEqual(stdout, status === 0 ? [] : [diagnostic]);
  }
});

test("historical build-first checking retains exact consumer roots and strict inherited options", () => {
  const specimen = fixture();
  addStandardLibrary(specimen.fileSystem);
  const consumerConfig = "tests/commands/table-text-stress/shared-stdin-review/tsconfig.consumer.json";
  specimen.fileSystem.mkdirSync(dirname(join(root, consumerConfig)), { recursive: true });
  specimen.fileSystem.writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: {
    strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true,
    module: "NodeNext", target: "ES2023", types: [], skipLibCheck: true,
  }, files: ["tests/check.ts"] }));
  const config = JSON.stringify({ extends: "../../../../tsconfig.json", compilerOptions: { noEmit: true, skipLibCheck: false }, files: ["selected-gnu.ts"], include: [], exclude: [] });
  specimen.fileSystem.writeFileSync(join(root, consumerConfig), config);
  const consumer = join(dirname(join(root, consumerConfig)), "selected-gnu.ts");
  specimen.fileSystem.writeFileSync(consumer, "export const optional: { value?: string } = { value: undefined };\nexport const indexed: string = ['value'][0];\n");
  const result = checkHistoricalSources(root, { ...specimen, boundaries, config: consumerConfig });
  assert.deepEqual(result.program.getRootFileNames(), [consumer]);
  assert.equal(result.program.getCompilerOptions().skipLibCheck, false);
  assert.equal(result.program.getCompilerOptions().exactOptionalPropertyTypes, true);
  assert.equal(result.program.getCompilerOptions().noUncheckedIndexedAccess, true);
  assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.code), [2375, 2322]);
  assert.equal(specimen.fileSystem.readFileSync(join(root, consumerConfig), "utf8"), config);
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries, config: "tests/arbitrary.json" }), /exact maintained configuration/);
});

test("abnormal compiler termination records phase diagnostics before failing", () => {
  const text = readRegularInput(packageRoot, "scripts/typecheck.mjs", 20000, fs, actualBoundaries).toString("utf8");
  const source = ts.createSourceFile("typecheck.mjs", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = source.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .find(variable => ts.isIdentifier(variable.name) && variable.name.text === "compile");
  assert.ok(declaration?.initializer);
  for (const label of ["source-and-tests", "negative-consumer", "resolution-consumer"]) {
    const stdout = [], stderr = [], messages = [], phases = [];
    const compile = new Script(`(${declaration.initializer.getText(source)})`).runInNewContext({
      assert, root, compiler: "/tsc", historicalCompiler: "/historical-models", compilerTimeout: 180000, sourceDependencies: true,
      report: { phases }, console: { log: message => messages.push(message) },
      process: { execPath: "/node", env: {}, stdout: { write: value => stdout.push(value) }, stderr: { write: value => stderr.push(value) } },
      spawnSync: () => ({
        status: null,
        signal: "SIGABRT",
        error: Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" }),
        stdout: "partial stdout\n" + "x".repeat(70000),
        stderr: "FATAL ERROR: MarkCompactCollector\n",
      }),
    });
    assert.throws(() => compile(label, ["--noEmit"]), /Compiler phase .* aborted .*signal=SIGABRT/);
    assert.equal(phases.length, 1);
    assert.equal(phases[0].label, label);
    assert.equal(phases[0].status, null);
    assert.equal(phases[0].signal, "SIGABRT");
    assert.equal(phases[0].error.code, "ETIMEDOUT");
    assert.match(phases[0].stdout, /^partial stdout\n.*truncated/s);
    assert.equal(phases[0].stderr, "FATAL ERROR: MarkCompactCollector\n");
    assert.equal(stdout.length, 1);
    assert.equal(stderr.length, 1);
  }
});


test("incremental source checks retain diagnostics, invalidate edits, and revalidate historical inputs", () => {
  const specimen = fixture();
  addStandardLibrary(specimen.fileSystem);
  const incrementalFile = "/package/cache/source.tsbuildinfo";
  specimen.baseHost.writeFile = (path, text) => {
    specimen.fileSystem.mkdirSync(dirname(path), { recursive: true });
    specimen.fileSystem.writeFileSync(path, text);
  };
  const first = checkHistoricalSources(root, { ...specimen, boundaries, incrementalFile });
  assert.ok(first.diagnostics.some(diagnostic => diagnostic.code === 2322));
  assert.ok(specimen.fileSystem.existsSync(incrementalFile));
  const warm = checkHistoricalSources(root, { ...specimen, boundaries, incrementalFile });
  assert.deepEqual(warm.diagnostics.map(diagnostic => diagnostic.code), first.diagnostics.map(diagnostic => diagnostic.code));
  specimen.fileSystem.writeFileSync(join(root, "tests/check.ts"), 'export const correct: string = "owned";\n');
  const updated = checkHistoricalSources(root, { ...specimen, boundaries, incrementalFile });
  assert.equal(updated.diagnostics.some(diagnostic => [2322, 7006].includes(diagnostic.code)), false);
  const caller = historicalTypeModelDefinitions[0].callers[0];
  specimen.fileSystem.writeFileSync(join(root, caller.path), "export const changed = true;");
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries, incrementalFile }), /historical|bytes|sha256/);
});

test("historical source checks admit bounded expanded package metadata", () => {
  const specimen = fixture();
  const manifest = JSON.stringify({ type: "module", description: "x".repeat(100000) });
  specimen.fileSystem.writeFileSync("/package/package.json", manifest);
  const result = checkHistoricalSources(root, { ...specimen, boundaries });
  assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 2322), "source diagnostics must still run");
  specimen.fileSystem.writeFileSync("/package/package.json", manifest + " ".repeat(300000));
  assert.throws(() => checkHistoricalSources(root, { ...specimen, boundaries }), /unadmitted type-input file or size: package.json/);
});

test("ordinary compiler resolution reuses filesystem probes across source directories", () => {
  const specimen = fixture();
  const counts = new Map();
  const host = createHistoricalCompilerHost(options, { callers: new Map(), models: new Map() }, {
    ...specimen.baseHost,
    fileExists(filename) {
      counts.set(filename, (counts.get(filename) ?? 0) + 1);
      return specimen.baseHost.fileExists(filename);
    },
  });
  for (const filename of ["tests/first.ts", "tests/nested/second.ts"]) {
    const caller = join(root, filename);
    const source = ts.createSourceFile(caller, 'import "/package/tests/normal.js";', ts.ScriptTarget.ES2023, true);
    const result = host.resolveModuleNameLiterals([source.statements[0].moduleSpecifier], caller, undefined, options, source);
    assert.equal(result[0].resolvedModule.resolvedFileName, join(root, "tests/normal.ts"));
  }
  assert.equal(counts.get(join(root, "tests/normal.ts")), 1);
});
