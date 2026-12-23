import type { PackageInfo } from "./model.js";
import { publicationNodeBuiltins } from "./node-builtins.js";
import path from "node:path";
import type ts from "typescript";
import { isCanonicalNativeClosure, type NativeClosure } from "./native-assets.js";
export { collectCanonicalNativeAssets } from "./native-assets.js";
export type { NativeClosure, NativeAssetFiles } from "./native-assets.js";

// Source workspaces with established public package identities.
export const stagedSafePackages = ["safe-fs", "safe-js", "safe-bash"] as const;

export function externalizesBundledFilesystem(pkg: PackageInfo): boolean {
  return Boolean(pkg.peerDependencies[canonicalFs.specifier]) &&
    Boolean(pkg.scripts.prepack?.includes("manage-bundled-workspace-deps.mjs prepare "));
}

export const canonicalFsRoutes = [
  {
    workspace: "@poe-code/safe-fs",
    specifier: "poe-code/safe-fs",
    key: "./safe-fs",
    runtime: {
      node: "dist/shared/safe-js/safe-fs.js",
      browser: "dist/shared/safe-js/browser/safe-fs.js"
    },
    types: { node: "dist/types/safe-fs/index.d.ts", browser: "dist/types/safe-fs/core.d.ts" }
  },
  {
    workspace: "@poe-code/safe-fs/core",
    specifier: "poe-code/safe-fs/core",
    key: "./safe-fs/core",
    runtime: {
      node: "dist/shared/safe-js/safe-fs-core.js",
      browser: "dist/shared/safe-js/browser/safe-fs-core.js"
    },
    types: { node: "dist/types/safe-fs/core.d.ts", browser: "dist/types/safe-fs/core.d.ts" }
  },
  {
    workspace: "@poe-code/safe-fs/node",
    specifier: "poe-code/safe-fs/node",
    key: "./safe-fs/node",
    runtime: { node: "dist/shared/safe-js/safe-fs-node.js", browser: null },
    types: {
      node: "dist/types/safe-fs/node-host.d.ts",
      browser: "dist/types/safe-fs/node-unavailable.d.ts"
    }
  },
  {
    workspace: "@poe-code/safe-fs/node/filesystem",
    specifier: "poe-code/safe-fs/node/filesystem",
    key: "./safe-fs/node/filesystem",
    runtime: { node: "dist/shared/safe-js/safe-fs-bridge.js", browser: null },
    types: {
      node: "dist/types/safe-fs/node/filesystem.d.ts",
      browser: "dist/types/safe-fs/node-unavailable.d.ts"
    }
  }
] as const;

export const canonicalFsProfiles = {
  node: {
    outdir: "dist/shared/safe-js"
  },
  browser: {
    outdir: "dist/shared/safe-js/browser"
  }
} as const;

export const canonicalFsExports = Object.fromEntries(
  canonicalFsRoutes.map((route) => [
    route.key,
    {
      types: { workerd: `./${route.types.browser}`, browser: `./${route.types.browser}`, default: `./${route.types.node}` },
      workerd: route.runtime.browser === null ? null : `./${route.runtime.browser}`,
      browser: route.runtime.browser === null ? null : `./${route.runtime.browser}`,
      import: `./${route.runtime.node}`
    }
  ])
);

const safeJsExports = Object.fromEntries(
  [
    ["./safe-js", "index"],
    ["./safe-js/core", "core"],
    ["./safe-js/cli", "cli"],
    ["./safejs", "index"],
    ["./safejs/core", "core"],
    ["./safejs/cli", "cli"]
  ].map(([route, entry]) => [
    route,
    {
      types: {
        ...(entry === "cli" ? {} : { workerd: "./dist/types/safe-js/workerd.d.ts" }),
        browser: entry === "core" ? "./dist/types/safe-js/core.d.ts" : "./dist/types/safe-fs/node-unavailable.d.ts",
        default: `./dist/types/safe-js/${entry}.d.ts`
      },
      ...(entry === "cli" ? {} : { workerd: "./dist/published/safe-js/workerd.js" }),
      browser: entry === "core" ? "./dist/published/safe-js/core.browser.js" : null,
      import: `./dist/shared/safe-js/${entry}.js`
    }
  ])
);

export const canonicalXml = {
  workspace: "@poe-code/xml-ast",
  specifier: "poe-code/safe-fs/core",
  source: "packages/xml-ast/src/index.ts",
  modules: ["index", "stream", "errors", "characters", "source", "frames", "attributes"],
  types: "dist/types/xml-ast/index.d.ts"
} as const;

const canonicalXmlSources = canonicalXml.modules.map(name => `${path.posix.dirname(canonicalXml.source)}/${name}.ts`);
const canonicalXmlTypes = canonicalXml.modules.map(name => `${path.posix.dirname(canonicalXml.types)}/${name}.d.ts`);

export const canonicalFs = {
  workspace: "@poe-code/safe-fs",
  specifier: "@poe-platform/safe-fs",
  routes: [
    ...canonicalFsRoutes.flatMap(route => [route.workspace, route.specifier].map(workspace => ({
      workspace, specifier: route.specifier.replace("poe-code/safe-fs", "@poe-platform/safe-fs")
    }))),
    { workspace: "@poe-code/safe-fs/runtime-core", specifier: "@poe-platform/safe-fs/core" },
    { workspace: "@poe-code/safe-fs/storage", specifier: "@poe-platform/safe-fs/core" },
    { workspace: "@poe-code/safe-fs/xml", specifier: "@poe-platform/safe-fs/core" },
    { ...canonicalXml, specifier: "@poe-platform/safe-fs/core" }
  ]
} as const;

export function publicFsSpecifier(specifier: string): string | undefined {
  if (specifier === canonicalXml.workspace) return "@poe-platform/safe-fs/core";
  for (const prefix of [canonicalFs.workspace, "poe-code/safe-fs", canonicalFs.specifier]) {
    if (specifier !== prefix && !specifier.startsWith(prefix + "/")) continue;
    const suffix = specifier.slice(prefix.length);
    return canonicalFs.specifier + (suffix === "/runtime-core" ? "/core" : suffix);
  }
}

export interface BundleMetafile {
  inputs?: Record<string, unknown>;
  outputs?: Record<
    string,
    {
      entryPoint?: string;
      imports?: { path?: string; external?: boolean; kind?: string }[];
      inputs?: Record<string, unknown>;
      cssBundle?: string;
    }
  >;
  canonicalBundle?: { entryPoints: string[]; metafile: BundleMetafile };
  browserCanonicalBundle?: { entryPoints: string[]; metafile: BundleMetafile };
  canonicalTypes?: Record<string, string[]>;
  canonicalEmptyTypes?: string[];
  canonicalNativeAssets?: NativeClosure;
}

export interface BundleIssue {
  external: string;
  reason: string;
}

interface PackageManifest {
  name: string;
  exports?: unknown;
  imports?: unknown;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function packedRuntimeImport(target: unknown, packedFiles: ReadonlySet<string>): boolean {
  if (typeof target === "string") {
    if (!target.startsWith("./") || target.endsWith(".d.ts") ||
        ![".js", ".mjs", ".cjs", ".wasm"].some(extension => target.endsWith(extension)) ||
        ["\\", "*", "?", "#", "%"].some(character => target.includes(character))) return false;
    const filename = target.slice(2);
    return filename.split("/").every(part => part && part !== "." && part !== "..") && packedFiles.has(filename);
  }
  const conditions = Object.entries(record(target)).filter(([condition]) => condition !== "types");
  return conditions.length > 0 && conditions.every(([, value]) => packedRuntimeImport(value, packedFiles));
}

function packageName(specifier: string): string | undefined {
  if (
    !specifier ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    [...specifier].some((character) => character.charCodeAt(0) <= 32) ||
    [":", "\\", "?", "#", "%"].some((character) => specifier.includes(character))
  )
    return undefined;
  const parts = specifier.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return undefined;
  if (specifier.startsWith("@")) {
    if (parts.length < 2 || parts[0].length === 1) return undefined;
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

export function findBundleIssues(
  manifest: PackageManifest,
  workspaceNames: ReadonlySet<string>,
  metafile: BundleMetafile,
  packedFiles: ReadonlySet<string>
): BundleIssue[] {
  const issues: BundleIssue[] = [];
  const native = metafile.canonicalNativeAssets;
  const nativeValid = isCanonicalNativeClosure(native, manifest.imports, packedFiles);
  const exported = record(manifest.exports);
  const routes = new Set<string>(canonicalFsRoutes.map((route) => route.specifier));
  const outputs = [
    ...Object.entries(metafile.outputs ?? {}),
    ...Object.entries(metafile.canonicalBundle?.metafile.outputs ?? {}),
    ...Object.entries(metafile.browserCanonicalBundle?.metafile.outputs ?? {})
  ];
  const emittedFiles = new Set(outputs.map(([filename]) => filename));
  const imports = new Set(
    outputs.flatMap(([, output]) =>
      (output.imports ?? [])
        .filter((dependency) => dependency.external)
        .map((dependency) => dependency.path ?? "")
    )
  );
  const runtimeDependencies = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}).filter(name => !manifest.peerDependenciesMeta?.[name]?.optional)
  ]);
  for (const specifier of [...imports].sort()) {
    if (publicationNodeBuiltins.has(specifier)) continue;
    // Native filesystem imports retain their authenticated closure check below.
    if (specifier.startsWith("#") && specifier !== "#safe-fs-native-seek" && Object.hasOwn(record(manifest.imports), specifier) &&
        packedRuntimeImport(record(manifest.imports)[specifier], packedFiles)) continue;
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && outputs.every(([filename, output]) => {
      if (!(output.imports ?? []).some(edge => edge.external && edge.path === specifier)) return true;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(filename), specifier));
      return packedFiles.has(target) && emittedFiles.has(target);
    })) continue;
    if (
      nativeValid &&
      specifier === native.specifier &&
      outputs.every(
        ([filename, output]) =>
          !(output.imports ?? []).some((edge) => edge.external && edge.path === specifier) ||
          (filename.startsWith(`${canonicalFsProfiles.node.outdir}/`) &&
            !filename.startsWith(`${canonicalFsProfiles.browser.outdir}/`) &&
            (metafile.canonicalBundle?.metafile.outputs?.[filename]?.imports ?? []).some(
              (edge) => edge.external && edge.path === specifier
            ))
      )
    )
      continue;
    if (routes.has(specifier) && manifest.name === "poe-code") continue;
    if (manifest.name === "poe-code" && (specifier === "poe-code/safe-bash/contracts" || specifier.startsWith("poe-code/safe-bash/contracts/"))) {
      const suffix = specifier.slice("poe-code/safe-bash/contracts".length);
      const entry = suffix ? suffix.slice(1) : "index";
      const route = record(exported[suffix ? "./safe-bash/contracts/*" : "./safe-bash/contracts"]);
      const runtimeRoot = ["packages/safe-bash-contracts/dist", "dist/shared/safe-bash-contracts"]
        .find(root => route.import === `./${root}/${suffix ? "*" : "index"}.js`);
      const typeRoot = ["packages/safe-bash-contracts/dist", "dist/types/safe-bash-contracts"]
        .find(root => route.types === `./${root}/${suffix ? "*" : "index"}.d.ts`);
      const runtime = `${runtimeRoot}/${entry}.js`;
      const types = `${typeRoot}/${entry}.d.ts`;
      if (entry.split("/").every(part => part && part !== "." && part !== "..") &&
          runtimeRoot !== undefined && typeRoot !== undefined &&
          Object.hasOwn(metafile.outputs ?? {}, runtime) && packedFiles.has(runtime) && packedFiles.has(types)) continue;
    }
    const dependency = packageName(specifier);
    const reason = !dependency
      ? "invalid-external"
      : dependency === manifest.name || (workspaceNames.has(dependency) && !runtimeDependencies.has(dependency))
        ? "workspace-not-inlined"
        : !runtimeDependencies.has(dependency)
          ? "undeclared-dependency"
          : undefined;
    if (reason) issues.push({ external: specifier, reason });
  }
  const exportKeys = Object.keys(exported).filter(
    (key) => key === "./safe-fs" || key.startsWith("./safe-fs/")
  );
  if (
    !metafile.canonicalBundle &&
    !metafile.browserCanonicalBundle &&
    !exportKeys.length &&
    ![...imports].some((specifier) => routes.has(specifier))
  )
    return issues;
  const fail = (reason: string, external: string = "poe-code/safe-fs") => {
    if (!issues.some((issue) => issue.external === external && issue.reason === reason))
      issues.push({ external, reason });
  };
  if (!runtimeDependencies.has(canonicalFs.specifier)) fail("missing-canonical-dependency");
  for (const route of canonicalFsRoutes) {
    if (manifest.name !== "poe-code" || JSON.stringify(exported[route.key]) !== JSON.stringify(canonicalFsExports[route.key]))
      fail("invalid-canonical-export", route.specifier);
  }
  if (exportKeys.some(key => !canonicalFsRoutes.some(route => route.key === key))) fail("invalid-canonical-export");
  for (const [key, expected] of Object.entries(safeJsExports)) {
    if (Object.hasOwn(exported, key) && JSON.stringify(exported[key]) !== JSON.stringify(expected))
      fail("invalid-node-only-safejs-export", `poe-code${key.slice(1)}`);
  }
  const allInputs = [metafile.inputs, metafile.canonicalBundle?.metafile.inputs, metafile.browserCanonicalBundle?.metafile.inputs];
  if (allInputs.some(inputs => Object.keys(inputs ?? {}).some(input => input.startsWith("packages/safe-fs/") || canonicalXmlSources.includes(input))))
    fail("duplicate-canonical-runtime");
  const declarations = new Map<string, string>();
  for (const route of canonicalFsRoutes) declarations.set(route.types.node, publicFsSpecifier(route.specifier)!);
  const emptyTypes = "dist/types/safe-fs/node-unavailable.d.ts";
  if (!metafile.canonicalEmptyTypes?.includes(emptyTypes)) fail("nonempty-browser-node-types", "poe-code/safe-fs/node");
  for (const filename of packedFiles) {
    if (filename.startsWith("packages/safe-fs/dist/") || filename.startsWith("packages/xml-ast/dist/") ||
        filename.startsWith("dist/types/xml-ast/") || filename.startsWith("dist/shared/safe-js/native/") ||
        filename.startsWith("dist/types/safe-fs/") && filename !== emptyTypes && !declarations.has(filename))
      fail("duplicate-packed-runtime");
  }
  if (Object.keys(record(manifest.imports)).some(key => key.startsWith("#safe-fs-"))) fail("private-canonical-import");
  for (const [filename, specifier] of declarations) {
    if (!packedFiles.has(filename)) fail("unpacked-canonical-types");
    const edges = metafile.canonicalTypes?.[filename];
    if (!edges || edges.length !== 1 || edges[0] !== specifier) fail("noncanonical-types");
  }
  for (const profile of ["node", "browser"] as const) {
    const canonical = profile === "node" ? metafile.canonicalBundle : metafile.browserCanonicalBundle;
    if (!canonical) { fail("missing-canonical-root"); continue; }
    const outputs = canonical.metafile.outputs ?? {};
    for (const source of canonical.entryPoints) {
      if (!Object.values(outputs).some(output => output.entryPoint === source)) fail("missing-declared-root");
    }
    for (const route of canonicalFsRoutes) {
      const runtime = route.runtime[profile];
      if (runtime === null) continue;
      const specifier = publicFsSpecifier(route.specifier)!;
      const source = "public-safe-fs:" + specifier;
      const output = canonical.metafile.outputs?.[runtime];
      if (!canonical.entryPoints.includes(source) || output?.entryPoint !== source) fail("invalid-canonical-root", route.specifier);
      if (!Object.hasOwn(canonical.metafile.inputs ?? {}, source)) fail("missing-canonical-source", route.specifier);
      if (!packedFiles.has(runtime)) fail("unpacked-canonical-output", route.specifier);
      if (!output || Object.keys(output.inputs ?? {}).some(input => input !== source) ||
          output.imports?.length !== 1 || output.imports[0]?.external !== true || output.imports[0]?.path !== specifier)
        fail("noncanonical-runtime", route.specifier);
    }
    for (const filename of Object.keys(canonical.metafile.outputs ?? {})) {
      let directory = path.posix.dirname(filename);
      while (directory !== ".") {
        if (packedFiles.has(`${directory}/package.json`)) fail("nested-canonical-package-scope");
        directory = path.posix.dirname(directory);
      }
    }
  }
  return issues;
}

export async function collectCanonicalDeclarations(
  rootDir: string,
  files: {
    readdir(filename: string): Promise<{ name: string; isDirectory(): boolean }[]>;
    readFile(filename: string): Promise<string>;
  }
): Promise<Pick<BundleMetafile, "canonicalTypes" | "canonicalEmptyTypes">> {
  const { default: ts } = await import("typescript");
  const declarations = await collectPackageFiles(
    rootDir,
    ["dist/types/safe-fs/**/*.d.ts", ...canonicalXmlTypes],
    files
  );
  const canonicalTypes: Record<string, string[]> = {};
  const canonicalEmptyTypes: string[] = [];
  for (const filename of declarations) {
    const source = ts.createSourceFile(
      filename,
      await files.readFile(path.join(rootDir, filename)),
      ts.ScriptTarget.Latest,
      true
    );
    const imports = new Set<string>(source.referencedFiles.map((reference) => reference.fileName));
    const visit = (node: ts.Node): void => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        imports.add(node.moduleSpecifier.text);
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      )
        imports.add(node.argument.literal.text);
      if (
        ts.isExternalModuleReference(node) &&
        node.expression &&
        ts.isStringLiteral(node.expression)
      )
        imports.add(node.expression.text);
      ts.forEachChild(node, visit);
    };
    visit(source);
    for (const reference of source.typeReferenceDirectives)
      imports.add(`types:${reference.fileName}`);
    canonicalTypes[filename] = [...imports];
    if (
      source.statements.length === 1 &&
      source.statements.every(
        (statement) =>
          ts.isExportDeclaration(statement) &&
          !statement.moduleSpecifier &&
          statement.exportClause &&
          ts.isNamedExports(statement.exportClause) &&
          statement.exportClause.elements.length === 0
      )
    )
      canonicalEmptyTypes.push(filename);
  }
  return { canonicalTypes, canonicalEmptyTypes };
}

export async function collectPackageFiles(
  rootDir: string,
  entries: readonly string[],
  files: {
    readdir(filename: string): Promise<{ name: string; isDirectory(): boolean }[]>;
    stat?(filename: string): Promise<{ isFile(): boolean }>;
  }
): Promise<Set<string>> {
  const packed = new Set<string>();
  async function visit(filename: string, declarationExtension?: string): Promise<void> {
    const absolute = path.join(rootDir, filename);
    let children;
    try {
      children = await files.readdir(absolute);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      if (code !== "ENOTDIR") throw error;
      if (
        (!declarationExtension || filename.endsWith(declarationExtension)) &&
        (!files.stat || (await files.stat(absolute)).isFile())
      )
        packed.add(filename);
      return;
    }
    for (const child of children) {
      const relative = path.posix.join(filename, child.name);
      if (child.isDirectory()) await visit(relative, declarationExtension);
      else if (!declarationExtension || child.name.endsWith(declarationExtension)) packed.add(relative);
    }
  }
  const excludedSuffixes: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith("!**/*.") && !entry.slice("!**/*.".length).includes("/") && !entry.slice("!**/*.".length).includes("*")) {
      excludedSuffixes.push(entry.slice("!**/*".length));
      continue;
    }
    if (entry.startsWith("!")) {
      if ([".d.ts", ".d.mts", ".d.cts"].some(extension => entry.endsWith("/**/*" + extension))) {
        for (const filename of await collectPackageFiles(rootDir, [entry.slice(1)], files)) packed.delete(filename);
        continue;
      }
      const pattern = entry.slice(1);
      if (!pattern || pattern.startsWith("/") || pattern.split("/").some(part => !part || part === "." || part === "..") ||
        ["*", "?", "[", "]", "{", "}", "!", "\\"].some(character => pattern.includes(character))) {
        throw new Error(`Unsupported package files entry: ${entry}`);
      }
      for (const filename of packed) {
        if (filename === pattern || filename.startsWith(pattern + "/"))
          packed.delete(filename);
      }
      continue;
    }
    const declarationExtension = [".d.ts", ".d.mts", ".d.cts"].find(extension => entry.endsWith("/**/*" + extension));
    const directory = declarationExtension ? entry.slice(0, -("/**/*" + declarationExtension).length) : entry;
    const components = directory.split("/");
    const wildcard = components.findIndex(component => component.includes("*"));
    if (directory.startsWith("/") || components.includes("..") ||
      wildcard !== -1 && (!declarationExtension || components[wildcard]!.split("*").length !== 2 ||
        components.slice(wildcard + 1).some(component => component.includes("*")))) {
      throw new Error(`Unsupported package files entry: ${entry}`);
    }
    if (wildcard !== -1) {
      const parent = components.slice(0, wildcard).join("/");
      const [prefix, suffix] = components[wildcard]!.split("*");
      const children = await files.readdir(path.join(rootDir, parent)).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      });
      for (const child of children) {
        if (child.isDirectory() && child.name.startsWith(prefix!) && child.name.endsWith(suffix!))
          await visit(path.posix.join(parent, child.name, ...components.slice(wildcard + 1)), declarationExtension);
      }
    } else await visit(directory, declarationExtension);
  }
  for (const file of packed) {
    if (excludedSuffixes.some(suffix => file.endsWith(suffix))) packed.delete(file);
  }
  return packed;
}
