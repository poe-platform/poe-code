import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, test, vi } from "vitest";

afterEach(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); });
import { createFsFromVolume, Volume } from "memfs";
import ts from "typescript";

interface DependencyBinding {
  name: string;
  directory: string;
  files: Map<string, string>;
}

interface Binding {
  exports: Record<string, { types: string }>;
  declarations: Map<string, string>;
  publicAliases?: string[];
  dependencies?: DependencyBinding[];
  filesystem?: {
    name: string;
    metadataSha256: string;
    declarations: Map<string, string>;
    publicEntries: Map<string, string>;
    privateEntries: Map<string, string>;
    publicAliases?: string[];
  };
}
const { createBuiltPackageBinding, assertBuiltConsumerResolution, publicDeclarationEntries, stageConsumerDependencies, copyConsumerDependencies, stageStandaloneConsumerPackage } = await import(
  new URL("../packages/safe-bash/scripts/typecheck-consumers.mjs", import.meta.url).href
) as {
  createBuiltPackageBinding(root: string): Binding;
  assertBuiltConsumerResolution(trace: string, consumer: string, root: string, binding: Binding): void;
  publicDeclarationEntries(binding: { exports: Record<string, { types: string }>; declarations: Map<string, string> }): Map<string, string>;
  stageConsumerDependencies(root: string, temporary: string, packageRoots: string[], artifactRoots?: string[]): DependencyBinding[];
  copyConsumerDependencies(dependencies: DependencyBinding[], source: string, destination: string): DependencyBinding[];
  stageStandaloneConsumerPackage(root: string, temporary: string): Promise<unknown>;
};
const hash = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");
const resolution = (specifier: string, target: string, importer: string): string =>
  `======== Resolving module '${specifier}' from '${importer}'. ========\n======== Module name '${specifier}' was successfully resolved to '${target}'. ========\n`;

test.each([false, true])("standalone staging preserves hoisted dependencies and package overrides (local=%s)", async local => {
  const root = "/checkout/packages/safe-bash";
  const candidate = "/staging/publication/packages/safe-bash";
  const memory = createFsFromVolume(Volume.fromJSON({
    [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
    [root + "/dist/index.d.ts"]: "export {};",
    [root + "/scripts/build.mjs"]: "export {};",
    "/checkout/scripts/isolated-package.mjs": "export {};",
    "/checkout/node_modules/hoisted/index.d.ts": 'export { Root } from "overridden";',
    "/checkout/node_modules/overridden/index.d.ts": "export interface Root {}",
    "/checkout/node_modules/@poe-platform/safe-fs/index.d.ts": "export declare class FileSystem { private identity; }",
    ...(local ? { [root + "/node_modules/overridden/index.d.ts"]: "export interface Local {}" } : {}),
  }));
  memory.mkdirSync("/checkout/node_modules/@poe-code");
  memory.symlinkSync("../@poe-platform/safe-fs", "/checkout/node_modules/@poe-code/safe-fs", "dir");
  for (const name of ["existsSync", "lstatSync", "readFileSync", "readdirSync", "realpathSync", "mkdirSync", "writeFileSync", "symlinkSync"] as const) {
    vi.spyOn(fs, name).mockImplementation(memory[name] as never);
  }
  // memfs has no synchronous recursive copy implementation.
  vi.spyOn(fs, "cpSync").mockImplementation(function copy(source, destination, options) {
    const from = String(source), to = String(destination);
    if (options?.filter && !options.filter(from, to)) return;
    if (memory.lstatSync(from).isSymbolicLink()) {
      memory.symlinkSync(options?.verbatimSymlinks ? memory.readlinkSync(from) : memory.realpathSync(from), to);
    } else if (memory.lstatSync(from).isDirectory()) {
      memory.mkdirSync(to, { recursive: true });
      for (const name of memory.readdirSync(from)) copy(join(from, String(name)), join(to, String(name)), options);
    } else memory.copyFileSync(from, to);
  });
  const packaged = new Error("reached packaging with complete dependency layout");
  const execute = vi.spyOn(childProcess, "execFileSync").mockImplementation(() => {
    const host: ts.ModuleResolutionHost = {
      fileExists: path => memory.existsSync(path),
      readFile: path => memory.existsSync(path) ? String(memory.readFileSync(path)) : undefined,
    };
    const resolve = (name: string, importer: string) => ts.resolveModuleName(name, importer,
      { moduleResolution: ts.ModuleResolutionKind.Node10 }, host).resolvedModule?.resolvedFileName;
    const hoisted = "/staging/publication/node_modules/hoisted/index.d.ts";
    assert.equal(resolve("hoisted", candidate + "/dist/index.d.ts"), hoisted);
    const filesystem = "/staging/publication/node_modules/@poe-platform/safe-fs/index.d.ts";
    const alias = resolve("@poe-code/safe-fs", candidate + "/dist/index.d.ts");
    assert.ok(alias);
    assert.equal(memory.realpathSync(alias), filesystem);
    assert.equal(resolve("@poe-platform/safe-fs", candidate + "/dist/index.d.ts"), filesystem);
    assert.equal(resolve("overridden", candidate + "/dist/index.d.ts"), local
      ? candidate + "/node_modules/overridden/index.d.ts"
      : "/staging/publication/node_modules/overridden/index.d.ts");
    assert.equal(resolve("overridden", hoisted), "/staging/publication/node_modules/overridden/index.d.ts");
    throw packaged;
  });
  syncBuiltinESMExports();
  await assert.rejects(stageStandaloneConsumerPackage(root, "/staging"), error => error === packaged);
  assert.equal(execute.mock.calls.length, 1);
});

test("public wildcard selectors expand only authenticated artifact declarations and honor explicit exports", () => {
  const exports = { "./contracts/*": { types: "./dist/contracts/*.d.ts" }, "./contracts/private": { types: "./dist/other.d.ts" } };
  const memory = createFsFromVolume(Volume.fromJSON({
    "/artifact/package.json": JSON.stringify({ name: "artifact", exports }),
    "/artifact/dist/contracts/path.d.ts": "export {};", "/artifact/dist/contracts/private.d.ts": "export {};",
    "/artifact/dist/contracts/nested/value.d.ts": "export {};", "/artifact/dist/other.d.ts": "export {};",
    "/artifact/src/secret.ts": "export {};",
  }));
  for (const name of ["existsSync", "lstatSync", "readFileSync", "readdirSync", "realpathSync"] as const) vi.spyOn(fs, name).mockImplementation(memory[name] as never);
  syncBuiltinESMExports();
  const binding = createBuiltPackageBinding("/artifact");
  const declarations = binding.declarations;
  assert.deepEqual(publicDeclarationEntries(binding), new Map([
    ["./contracts/path", "dist/contracts/path.d.ts"], ["./contracts/nested/value", "dist/contracts/nested/value.d.ts"],
    ["./contracts/private", "dist/other.d.ts"],
  ]));
  assert.throws(() => publicDeclarationEntries({ exports: { "./empty/*": { types: "./dist/missing/*.d.ts" } }, declarations }), /authenticated declarations/);
  assert.throws(() => publicDeclarationEntries({ exports: { ".": { types: "../src/index.ts" } }, declarations }), /built declaration/);
  assert.throws(() => publicDeclarationEntries({ exports: { "./wrong/*": { types: "./dist/other.d.ts" } }, declarations }), /wildcard/);
});

function fixture(workspace = true) {
  const consumer = workspace ? "/checkout" : "/consumer";
  const candidate = workspace ? "/checkout/packages/safe-bash" : "/consumer/node_modules/@poe-platform/safe-bash";
  const peer = workspace ? "/checkout/packages/safe-fs" : "/consumer/node_modules/@poe-platform/safe-fs";
  const manifest = JSON.stringify({ name: "@poe-platform/safe-bash", exports: { ".": { types: "./dist/index.d.ts" } } });
  const peerManifest = JSON.stringify({ name: "@poe-platform/safe-fs" });
  const declarations = { "dist/index.d.ts": "export interface FileSystem {}", "dist/platform.d.ts": "export {};" };
  const memory = createFsFromVolume(Volume.fromJSON({
    [join(candidate, "package.json")]: manifest,
    [join(candidate, "dist/index.d.ts")]: "export interface Shell {}",
    [join(candidate, "dist/other.d.ts")]: "export interface Other {}",
    [join(candidate, "src/helper.ts")]: "export {};",
    [join(candidate, "tests/consumer.ts")]: "export {};",
    [join(peer, "package.json")]: peerManifest,
    ...Object.fromEntries(Object.entries(declarations).map(([path, text]) => [join(peer, path), text])),
    [join(peer, "src/private.ts")]: "export {};",
    [join(peer, "dist/unadmitted.d.ts")]: "export {};",
    [join(consumer, "node_modules/@types/node/index.d.ts")]: "export {};",
    [join(consumer, "node_modules/undici-types/index.d.ts")]: "export {};",
    ["/foreign/index.d.ts"]: "export {};",
  }));
  if (workspace) memory.mkdirSync(join(consumer, "node_modules/@poe-platform"), { recursive: true });
  if (workspace) memory.symlinkSync(candidate, join(consumer, "node_modules/@poe-platform/safe-bash"));
  if (workspace) memory.symlinkSync(peer, join(consumer, "node_modules/@poe-platform/safe-fs"));
  for (const name of ["existsSync", "lstatSync", "readFileSync", "readdirSync", "realpathSync"] as const) {
    vi.spyOn(fs, name).mockImplementation(memory[name] as never);
  }
  syncBuiltinESMExports();
  const binding = createBuiltPackageBinding(candidate);
  binding.filesystem = {
    name: "@poe-platform/safe-fs", metadataSha256: hash(peerManifest),
    declarations: new Map(Object.entries(declarations).map(([path, text]) => [path, hash(text)])),
    publicEntries: new Map([["@poe-platform/safe-fs", "dist/index.d.ts"]]),
    privateEntries: new Map([["#safe-fs-platform", "dist/platform.d.ts"]]),
  };
  const importer = join(candidate, "tests/consumer.ts");
  const publicTrace = resolution("@poe-platform/safe-bash", join(candidate, "dist/index.d.ts"), importer);
  return {
    candidate, peer, consumer, importer, memory, binding, publicTrace,
    check(trace = publicTrace) { assertBuiltConsumerResolution(trace, consumer, candidate, binding); },
  };
}

for (const workspace of [true, false]) {
  test(`consumer ownership admits authenticated candidate and peer exports (workspace=${workspace})`, () => {
    const f = fixture(workspace);
    f.check(f.publicTrace + resolution("@poe-platform/safe-fs", join(f.peer, "dist/index.d.ts"), f.importer));
  });
}

test("source consumer retains explicit fixture and ambient dependency resolutions", () => {
  const f = fixture();
  f.check(f.publicTrace
    + resolution("../src/helper.js", join(f.candidate, "src/helper.ts"), f.importer)
    + resolution("undici-types", join(f.consumer, "node_modules/undici-types/index.d.ts"), join(f.consumer, "node_modules/@types/node/index.d.ts"))
    + resolution("./other.js", join(f.candidate, "dist/other.d.ts"), join(f.candidate, "dist/index.d.ts")));
});

test("authenticated peer private and relative closure stays admitted", () => {
  const f = fixture();
  const importer = join(f.peer, "dist/index.d.ts");
  f.check(f.publicTrace
    + resolution("#safe-fs-platform", join(f.peer, "dist/platform.d.ts"), importer)
    + resolution("./platform.js", join(f.peer, "dist/platform.d.ts"), importer));
});

for (const [label, specifier, destination, origin, message] of [
  ["peer public import cannot select candidate", "@poe-platform/safe-fs", "candidate", "fixture", /foreign peer/],
  ["peer relative import cannot select candidate", "../../../safe-bash/dist/index.js", "candidate", "peer", /foreign peer/],
  ["peer private import cannot select candidate", "#safe-fs-platform", "candidate", "peer", /foreign peer/],
  ["fixture private import cannot select candidate", "#safe-fs-platform", "candidate", "fixture", /foreign peer/],
  ["peer public import cannot select ambient dependency", "@poe-platform/safe-fs", "ambient", "fixture", /foreign peer/],
  ["peer relative import cannot select ambient dependency", "../../../node_modules/undici-types/index.js", "ambient", "peer", /foreign peer/],
  ["fixture cannot borrow peer private mapping", "#safe-fs-platform", "platform", "fixture", /must originate/],
  ["unadmitted private mapping rejected", "#unknown", "platform", "peer", /unadmitted peer private/],
  ["wrong private target rejected", "#safe-fs-platform", "public", "peer", /wrong declaration/],
  ["wrong public target rejected", "@poe-platform/safe-fs", "platform", "fixture", /wrong declaration/],
  ["unadmitted public subpath rejected", "@poe-platform/safe-fs/private", "public", "fixture", /unadmitted peer public/],
  ["unknown peer declaration rejected", "./unadmitted.js", "unknown", "fixture", /authenticated public closure/],
  ["peer source fallback rejected", "../src/private.js", "source", "fixture", /authenticated public closure/],
  ["peer foreign fallback rejected", "./foreign.js", "foreign", "peer", /foreign peer/],
] as const) {
  test(label, () => {
    const f = fixture();
    const targets = {
      candidate: join(f.candidate, "dist/index.d.ts"), platform: join(f.peer, "dist/platform.d.ts"),
      public: join(f.peer, "dist/index.d.ts"), unknown: join(f.peer, "dist/unadmitted.d.ts"),
      source: join(f.peer, "src/private.ts"), foreign: "/foreign/index.d.ts",
      ambient: join(f.consumer, "node_modules/undici-types/index.d.ts"),
    };
    const importer = origin === "peer" ? targets.public : f.importer;
    assert.throws(() => f.check(resolution(specifier, targets[destination], importer) + f.publicTrace), message);
  });
}

test("candidate public and relative resolutions retain export and dist checks", () => {
  const f = fixture();
  assert.throws(() => f.check(resolution("@poe-platform/safe-bash", join(f.candidate, "dist/other.d.ts"), f.importer)), /wrong candidate export/);
  assert.throws(() => f.check(resolution("@poe-platform/safe-bash", join(f.candidate, "src/helper.ts"), f.importer)), /foreign candidate/);
  assert.throws(() => f.check(resolution("../src/helper.js", join(f.candidate, "src/helper.ts"), join(f.candidate, "dist/index.d.ts"))), /foreign candidate/);
});

test("legacy candidate aliases require the same authenticated public export", () => {
  const f = fixture(false);
  f.binding.publicAliases = ["virtual-bash"];
  f.check(resolution("virtual-bash", join(f.candidate, "dist/index.d.ts"), f.importer));
  assert.throws(() => f.check(f.publicTrace + resolution("virtual-bash", "/foreign/index.d.ts", f.importer)), /foreign candidate/);
  assert.throws(() => f.check(f.publicTrace + resolution("virtual-bash", join(f.candidate, "dist/other.d.ts"), f.importer)), /wrong candidate export/);
});

test("legacy filesystem aliases cannot borrow foreign or private declarations", () => {
  const f = fixture(false);
  f.binding.filesystem!.publicAliases = ["@poe-code/safe-fs", "poe-code/safe-fs"];
  const target = join(f.peer, "dist/index.d.ts");
  f.binding.filesystem!.publicEntries.set("@poe-code/safe-fs/core", "dist/index.d.ts");
  f.binding.filesystem!.publicEntries.set("poe-code/safe-fs", "dist/index.d.ts");
  f.check(f.publicTrace + resolution("@poe-code/safe-fs/core", target, f.importer) + resolution("poe-code/safe-fs", target, f.importer));
  assert.throws(() => f.check(f.publicTrace + resolution("@poe-code/safe-fs/core", "/foreign/index.d.ts", f.importer)), /foreign peer/);
  assert.throws(() => f.check(f.publicTrace + resolution("@poe-code/safe-fs/private", target, f.importer)), /unadmitted peer public/);
});

test("changed peer declaration bytes rejected", () => {
  const f = fixture();
  const target = join(f.peer, "dist/index.d.ts");
  f.memory.writeFileSync(target, "changed");
  assert.throws(() => f.check(resolution("@poe-platform/safe-fs", target, f.importer) + f.publicTrace), /peer declaration bytes changed/);
});

test("changed candidate declaration bytes rejected", () => {
  const f = fixture();
  f.memory.writeFileSync(join(f.candidate, "dist/index.d.ts"), "changed");
  assert.throws(() => f.check(), /candidate declaration bytes or file set changed/);
});

for (const owner of ["candidate", "peer"] as const) {
  test(`changed ${owner} metadata rejected`, () => {
    const f = fixture();
    f.memory.writeFileSync(join(f[owner], "package.json"), JSON.stringify({ name: owner, exports: {} }));
    assert.throws(() => f.check(), new RegExp(`${owner} (package )?metadata changed`));
  });
}

function dependencyFixture() {
  const candidate = "/consumer/node_modules/@poe-platform/safe-bash";
  const memory = createFsFromVolume(Volume.fromJSON({
    "/checkout/package.json": JSON.stringify({ name: "poe-code" }),
    [join(candidate, "package.json")]: JSON.stringify({ name: "@poe-platform/safe-bash", version: "1.0.0", type: "module",
      exports: { ".": { types: "./dist/index.d.ts" } }, dependencies: { "pdf-lib": "1.17.1", "shape-types": "2.0.0" } }),
    [join(candidate, "dist/index.d.ts")]: 'import type { PDFContext } from "pdf-lib"; export declare function serializePdf(context: PDFContext): number;',
    "/checkout/node_modules/pdf-lib/package.json": JSON.stringify({ name: "pdf-lib", version: "1.17.1", type: "module",
      types: "cjs/index.d.ts", dependencies: { "shape-types": "^1.0.0" } }),
    "/checkout/node_modules/pdf-lib/cjs/index.d.ts": 'import type { Shape } from "shape-types"; export interface PDFContext { readonly shape: Shape; }',
    "/checkout/node_modules/pdf-lib/cjs/index.js": 'throw new Error("runtime must not be read");',
    "/checkout/node_modules/pdf-lib/node_modules/shape-types/package.json": JSON.stringify({ name: "shape-types", version: "1.2.0", type: "module", types: "index.d.ts" }),
    "/checkout/node_modules/pdf-lib/node_modules/shape-types/index.d.ts": 'export interface Shape { readonly id: number; }',
    "/checkout/node_modules/shape-types/package.json": JSON.stringify({ name: "shape-types", version: "2.0.0", type: "module", types: "index.d.ts" }),
    "/checkout/node_modules/shape-types/index.d.ts": 'export interface Shape { readonly label: string; }',
    "/consumer/check.mts": 'import { serializePdf } from "@poe-platform/safe-bash"; serializePdf({ shape: { id: 1 } });',
    "/consumer/globals.d.ts": 'interface Array<T> { readonly length: number; [index: number]: T; } interface Boolean {} interface Function {} interface CallableFunction {} interface NewableFunction {} interface IArguments {} interface Number {} interface Object {} interface RegExp {} interface String {}',
  }));
  for (const name of ["existsSync", "lstatSync", "readFileSync", "readdirSync", "realpathSync", "mkdirSync", "writeFileSync"] as const) vi.spyOn(fs, name).mockImplementation(memory[name] as never);
  syncBuiltinESMExports();
  const diagnostics = (trace?: string[]) => {
    const options: ts.CompilerOptions = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, skipLibCheck: false, noLib: true, noEmit: true, types: [], traceResolution: trace !== undefined };
    const host: ts.CompilerHost = {
      ...ts.createCompilerHost(options),
      trace: message => trace?.push(message),
      fileExists: path => memory.existsSync(path),
      readFile: path => memory.existsSync(path) ? memory.readFileSync(path, "utf8") as string : undefined,
      directoryExists: path => memory.existsSync(path) && memory.statSync(path).isDirectory(),
      getSourceFile: (path, version) => memory.existsSync(path) ? ts.createSourceFile(path, memory.readFileSync(path, "utf8") as string, version, true) : undefined,
      realpath: path => memory.realpathSync(path) as string,
    };
    return ts.getPreEmitDiagnostics(ts.createProgram(["/consumer/check.mts", "/consumer/globals.d.ts"], options, host));
  };
  return { candidate, memory, diagnostics, stage: (artifacts: string[] = []) => stageConsumerDependencies("/checkout/packages/safe-bash", "/consumer", [candidate], artifacts) };
}

test("standalone consumers receive declared dependency types with their nested versions", () => {
  const f = dependencyFixture();
  assert.ok(f.diagnostics().some(diagnostic => diagnostic.code === 2307));
  const dependencies = f.stage();
  assert.deepEqual(f.diagnostics().map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")), []);
  assert.equal(f.memory.existsSync("/consumer/node_modules/pdf-lib/cjs/index.js"), false);
  assert.deepEqual(dependencies.map(binding => binding.name).sort(), ["pdf-lib", "shape-types", "shape-types"]);
  f.memory.writeFileSync("/consumer/check.mts", 'import { serializePdf } from "@poe-platform/safe-bash"; serializePdf({ shape: { id: "wrong" } });');
  assert.ok(f.diagnostics().some(diagnostic => diagnostic.code === 2322), "consumer strictness must still reject an incompatible argument");
});

for (const [rootVersion, workspaceVersion, accepted] of [
  ["25.9.4", "22.20.1", true],
  ["22.20.1", "25.9.4", false],
] as const) test(`artifact dependencies use the publishing root installation (${rootVersion}, nested ${workspaceVersion})`, () => {
  const f = dependencyFixture();
  const metadata = JSON.parse(f.memory.readFileSync(join(f.candidate, "package.json"), "utf8") as string);
  metadata.dependencies["@types/node"] = "^25.2.2";
  f.memory.writeFileSync(join(f.candidate, "package.json"), JSON.stringify(metadata));
  f.memory.writeFileSync("/checkout/package.json", JSON.stringify({ name: "poe-code", devDependencies: { "@types/node": "^25.2.2" } }));
  for (const [origin, version] of [["/checkout", rootVersion], ["/checkout/packages/safe-bash", workspaceVersion]] as const) {
    const directory = join(origin, "node_modules/@types/node");
    f.memory.mkdirSync(directory, { recursive: true });
    f.memory.writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "@types/node", version, types: "index.d.ts" }));
    f.memory.writeFileSync(join(directory, "index.d.ts"), `export type SelectedVersion = "${version}";`);
  }
  if (!accepted) {
    assert.throws(f.stage, /installed dependency version does not satisfy @types\/node@\^25\.2\.2/);
    return;
  }
  const dependencies = f.stage();
  const selected = dependencies.find(binding => binding.name === "@types/node")!;
  assert.equal(f.memory.readFileSync(join(selected.directory, "index.d.ts"), "utf8"), 'export type SelectedVersion = "25.9.4";');
  assert.equal(selected.files.get("index.d.ts"), hash('export type SelectedVersion = "25.9.4";'));
});

for (const installed of ["2.0.0", "1.2.0"]) test(`consumer declarations honor patched transitive overrides (${installed})`, () => {
  const f = dependencyFixture();
  f.memory.writeFileSync("/checkout/package.json", JSON.stringify({ name: "poe-code", overrides: {
    "shape-types": "https://registry.npmjs.org/shape-types/-/shape-types-2.0.0.tgz"
  } }));
  f.memory.writeFileSync("/checkout/node_modules/pdf-lib/node_modules/shape-types/package.json", JSON.stringify({
    name: "shape-types", version: installed, types: "index.d.ts"
  }));
  if (installed === "1.2.0") {
    assert.throws(f.stage, /installed dependency version does not satisfy shape-types@2\.0\.0/);
  } else {
    const dependencies = f.stage();
    assert.equal(dependencies.filter(dependency => dependency.name === "shape-types").length, 2);
    assert.equal(f.memory.readFileSync("/consumer/node_modules/pdf-lib/node_modules/shape-types/package.json", "utf8"),
      JSON.stringify({ name: "shape-types", version: "2.0.0", types: "index.d.ts" }));
  }
});

test("staged dependency declarations and metadata remain authenticated", () => {
  const f = dependencyFixture();
  const binding = createBuiltPackageBinding(f.candidate);
  binding.dependencies = f.stage();
  const entry = "/consumer/node_modules/pdf-lib/cjs/index.d.ts";
  const trace = resolution("@poe-platform/safe-bash", join(f.candidate, "dist/index.d.ts"), "/consumer/check.mts")
    + resolution("pdf-lib", entry, join(f.candidate, "dist/index.d.ts"))
    + resolution("shape-types", "/consumer/node_modules/pdf-lib/node_modules/shape-types/index.d.ts", entry);
  assertBuiltConsumerResolution(trace, "/consumer", f.candidate, binding);
  f.memory.writeFileSync(entry, "export interface PDFContext { readonly changed: true; }");
  assert.throws(() => assertBuiltConsumerResolution(trace, "/consumer", f.candidate, binding), /dependency declaration bytes changed/);
});

test("a staged dependency cannot fall back to declarations outside its admitted package", () => {
  const f = dependencyFixture();
  const binding = createBuiltPackageBinding(f.candidate);
  binding.dependencies = f.stage();
  const trace = resolution("@poe-platform/safe-bash", join(f.candidate, "dist/index.d.ts"), "/consumer/check.mts")
    + resolution("pdf-lib", "/checkout/node_modules/pdf-lib/cjs/index.d.ts", join(f.candidate, "dist/index.d.ts"));
  assert.throws(() => assertBuiltConsumerResolution(trace, "/consumer", f.candidate, binding), /foreign dependency/);
});

test("dependency staging rejects an installed version outside the declared range", () => {
  const f = dependencyFixture();
  f.memory.writeFileSync("/checkout/node_modules/pdf-lib/package.json", JSON.stringify({ name: "pdf-lib", version: "2.0.0", types: "cjs/index.d.ts" }));
  assert.throws(f.stage, /dependency version/);
});

test("staged dependency metadata cannot change after admission", () => {
  const f = dependencyFixture();
  const binding = createBuiltPackageBinding(f.candidate);
  binding.dependencies = f.stage();
  f.memory.writeFileSync("/consumer/node_modules/pdf-lib/package.json", JSON.stringify({ name: "pdf-lib", version: "1.17.1", types: "other.d.ts" }));
  assert.throws(() => assertBuiltConsumerResolution(
    resolution("@poe-platform/safe-bash", join(f.candidate, "dist/index.d.ts"), "/consumer/check.mts"),
    "/consumer", f.candidate, binding,
  ), /dependency metadata changed/);
});

test("dependency staging terminates manifest cycles using the existing ancestor installation", () => {
  const f = dependencyFixture();
  f.memory.writeFileSync("/checkout/node_modules/pdf-lib/node_modules/shape-types/package.json", JSON.stringify({
    name: "shape-types", version: "1.2.0", type: "module", types: "index.d.ts", dependencies: { "pdf-lib": "1.17.1" },
  }));
  assert.equal(f.stage().length, 3);
  assert.equal(f.memory.existsSync("/consumer/node_modules/pdf-lib/node_modules/shape-types/node_modules/pdf-lib"), false);
  assert.deepEqual(f.diagnostics().map(diagnostic => diagnostic.code), []);
});

test("dependency imports of the canonical filesystem retain the peer's existing authentication", () => {
  const f = fixture(false);
  const directory = "/consumer/node_modules/renderer";
  const metadata = JSON.stringify({ name: "renderer", version: "1.0.0" });
  f.memory.mkdirSync(directory, { recursive: true });
  f.memory.writeFileSync(join(directory, "package.json"), metadata);
  f.memory.writeFileSync(join(directory, "index.d.ts"), "export {};");
  f.binding.dependencies = [{ name: "renderer", directory, files: new Map([["package.json", hash(metadata)], ["index.d.ts", hash("export {};")]]) }];
  f.check(f.publicTrace + resolution("@poe-platform/safe-fs", join(f.peer, "dist/index.d.ts"), join(directory, "index.d.ts")));
  assert.throws(() => f.check(f.publicTrace + resolution("@poe-platform/safe-fs", "/foreign/index.d.ts", join(directory, "index.d.ts"))), /foreign peer/);
});

test("consumer dependency staging uses generated publication artifacts without an ambient installation", () => {
  const f = dependencyFixture();
  const metadata = JSON.parse(f.memory.readFileSync(join(f.candidate,"package.json"),"utf8") as string);
  metadata.dependencies["@poe-platform/safe-js"] = "1.2.3";
  f.memory.writeFileSync(join(f.candidate,"package.json"),JSON.stringify(metadata));
  const artifact = "/artifacts/safe-js";
  f.memory.mkdirSync(join(artifact,"dist"),{recursive:true});
  f.memory.writeFileSync(join(artifact,"package.json"),JSON.stringify({
    name:"@poe-platform/safe-js",version:"1.2.3",types:"dist/index.d.ts",dependencies:{"shape-types":"^2.0.0"},
  }));
  const declaration = "export interface Runtime { readonly isolated: true; }";
  f.memory.writeFileSync(join(artifact,"dist/index.d.ts"),declaration);
  const dependencies = f.stage([artifact]);
  const staged = dependencies.find(entry => entry.name === "@poe-platform/safe-js")!;
  assert.equal(staged.files.get("dist/index.d.ts"),hash(declaration));
  assert.equal(f.memory.readFileSync(join(staged.directory,"dist/index.d.ts"),"utf8"),declaration);
  assert.equal(f.memory.readFileSync(join(staged.directory,"node_modules/shape-types/index.d.ts"),"utf8"),'export interface Shape { readonly label: string; }');
  f.memory.writeFileSync(join(artifact,"package.json"),JSON.stringify({name:"@poe-platform/safe-js",version:"2.0.0",types:"dist/index.d.ts"}));
  assert.throws(() => f.stage([artifact]),/dependency version does not satisfy/);
});

test.each([
  "npm:@poe-platform/renderer@1.2.3",
  "https://registry.npmjs.org/@poe-platform/renderer/-/renderer-1.2.3.tgz",
])("consumer declarations retain exact published alias identity: %s", specifier => {
  const f = dependencyFixture();
  const metadata = JSON.parse(f.memory.readFileSync(join(f.candidate, "package.json"), "utf8") as string);
  metadata.dependencies.renderer = specifier;
  f.memory.writeFileSync(join(f.candidate, "package.json"), JSON.stringify(metadata));
  const artifact = "/publication/node_modules/renderer";
  f.memory.mkdirSync(artifact, { recursive: true });
  f.memory.writeFileSync(join(artifact, "package.json"), JSON.stringify({ name: "@poe-platform/renderer", version: "1.2.3", types: "index.d.ts" }));
  f.memory.writeFileSync(join(artifact, "index.d.ts"), "export interface Renderer {}");
  const staged = f.stage([artifact]).find(entry => entry.name === "renderer")!;
  assert.equal(f.memory.readFileSync(join(staged.directory, "index.d.ts"), "utf8"), "export interface Renderer {}");
  f.memory.writeFileSync(join(artifact, "package.json"), JSON.stringify({ name: "unexpected", version: "1.2.3", types: "index.d.ts" }));
  assert.throws(() => f.stage([artifact]), /dependency identity changed/);
});

test("published artifacts retain their own nested declaration dependencies", () => {
  const f = dependencyFixture();
  const artifact = "/publication/node_modules/pdf-lib";
  f.memory.mkdirSync(join(artifact, "node_modules/shape-types"), { recursive: true });
  f.memory.writeFileSync(join(artifact, "package.json"), JSON.stringify({ name: "pdf-lib", version: "1.17.1", types: "index.d.ts", dependencies: { "shape-types": "1.2.0" } }));
  f.memory.writeFileSync(join(artifact, "index.d.ts"), "export {};");
  f.memory.writeFileSync(join(artifact, "node_modules/shape-types/package.json"), JSON.stringify({ name: "shape-types", version: "1.2.0", types: "index.d.ts" }));
  f.memory.writeFileSync(join(artifact, "node_modules/shape-types/index.d.ts"), "export interface Shape { readonly bundled: true; }");
  const dependencies = f.stage([artifact]);
  const nested = dependencies.find(entry => entry.directory === "/consumer/node_modules/pdf-lib/node_modules/shape-types")!;
  assert.equal(f.memory.readFileSync(join(nested.directory, "index.d.ts"), "utf8"), "export interface Shape { readonly bundled: true; }");
});

test("published dependencies shared by commands remain hoisted once", () => {
  const f = dependencyFixture();
  const artifacts = ["/publication/node_modules/pdf-lib", "/publication/node_modules/shape-types"];
  for (const directory of artifacts) f.memory.mkdirSync(directory, { recursive: true });
  f.memory.writeFileSync(join(artifacts[0]!, "package.json"), JSON.stringify({ name: "pdf-lib", version: "1.17.1", types: "index.d.ts", dependencies: { "shape-types": "2.0.0" } }));
  f.memory.writeFileSync(join(artifacts[0]!, "index.d.ts"), "export {};");
  f.memory.writeFileSync(join(artifacts[1]!, "package.json"), JSON.stringify({ name: "shape-types", version: "2.0.0", types: "index.d.ts" }));
  f.memory.writeFileSync(join(artifacts[1]!, "index.d.ts"), "export interface Shape {}");
  const dependencies = f.stage(artifacts);
  assert.deepEqual(dependencies.map(entry => entry.directory).sort(), ["/consumer/node_modules/pdf-lib", "/consumer/node_modules/shape-types"]);
});

test("packed sibling declarations resolve through the same installed filesystem", () => {
  const f = dependencyFixture();
  const filesystem = "/consumer/node_modules/@poe-platform/safe-fs";
  const sibling = "/artifacts/safe-js";
  const filesystemMetadata = JSON.stringify({ name: "@poe-platform/safe-fs", version: "1.0.0", type: "module",
    exports: { ".": { types: "./dist/index.d.ts" } } });
  const filesystemTypes = "export declare class FileSystem { private readonly identity; }";
  for (const directory of [filesystem, sibling]) f.memory.mkdirSync(join(directory, "dist"), { recursive: true });
  f.memory.writeFileSync(join(filesystem, "package.json"), filesystemMetadata);
  f.memory.writeFileSync(join(filesystem, "dist/index.d.ts"), filesystemTypes);
  f.memory.writeFileSync(join(sibling, "package.json"), JSON.stringify({ name: "@poe-platform/safe-js", version: "1.0.0", type: "module",
    exports: { ".": { types: "./dist/index.d.ts" } }, dependencies: { "@poe-platform/safe-fs": "1.0.0", "pdf-lib": "1.17.1" } }));
  f.memory.writeFileSync(join(sibling, "dist/index.d.ts"),
    'import type { FileSystem } from "@poe-platform/safe-fs"; import type { PDFContext } from "pdf-lib"; export declare function evaluate(filesystem: FileSystem, context: PDFContext): void;');
  f.memory.writeFileSync(join(sibling, "dist/index.js"), 'throw new Error("runtime must not be staged");');
  f.memory.writeFileSync(join(f.candidate, "package.json"), JSON.stringify({ name: "@poe-platform/safe-bash", version: "1.0.0", type: "module",
    exports: { ".": { types: "./dist/index.d.ts" } }, dependencies: { "@poe-platform/safe-fs": "1.0.0", "@poe-platform/safe-js": "1.0.0" } }));
  f.memory.writeFileSync(join(f.candidate, "dist/index.d.ts"),
    'export { FileSystem } from "@poe-platform/safe-fs"; export { evaluate } from "@poe-platform/safe-js";');
  f.memory.writeFileSync("/consumer/check.mts",
    'import { FileSystem, evaluate } from "@poe-platform/safe-bash"; evaluate(new FileSystem(), { shape: { id: 1 } });');
  assert.ok(f.diagnostics().some(diagnostic => diagnostic.code === 2307));
  const dependencies = stageConsumerDependencies("/checkout/packages/safe-bash", "/staging", [f.candidate, filesystem], [sibling]);
  const binding = createBuiltPackageBinding(f.candidate);
  binding.dependencies = copyConsumerDependencies(dependencies, "/staging", "/consumer");
  binding.filesystem = { name: "@poe-platform/safe-fs", metadataSha256: hash(filesystemMetadata),
    declarations: new Map([["dist/index.d.ts", hash(filesystemTypes)]]),
    publicEntries: new Map([["@poe-platform/safe-fs", "dist/index.d.ts"]]), privateEntries: new Map() };
  const trace: string[] = [];
  assert.deepEqual(f.diagnostics(trace).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")), []);
  assertBuiltConsumerResolution(trace.join("\n"), "/consumer", f.candidate, binding);
  assert.equal(f.memory.existsSync("/consumer/node_modules/@poe-platform/safe-js/dist/index.js"), false);
  assert.equal(f.memory.existsSync("/consumer/node_modules/@poe-platform/safe-js/node_modules/@poe-platform/safe-fs"), false);
  f.memory.writeFileSync(join(sibling, "package.json"), JSON.stringify({ name: "@poe-platform/safe-js", version: "2.0.0" }));
  assert.throws(() => stageConsumerDependencies("/checkout/packages/safe-bash", "/other", [f.candidate, filesystem], [sibling]), /dependency version/);
  f.memory.writeFileSync("/staging/node_modules/@poe-platform/safe-js/dist/index.d.ts", "export {};");
  assert.throws(() => copyConsumerDependencies(dependencies, "/staging", "/other"), /dependency declaration bytes changed/);
});
