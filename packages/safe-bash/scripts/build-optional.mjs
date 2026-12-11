import * as fs from "node:fs";
import { publishedSpec } from "./build.mjs";
import path from "node:path";
import { builtinModules } from "node:module";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import glob from "fast-glob";
import ts from "typescript";
import { rewriteModuleSpecifiers } from "../../../scripts/module-specifiers.mjs";
import { assertSafeOutputDirectory } from "../../../scripts/guard-package-dist.mjs";

function below(directory, filename) {
  return filename.startsWith(directory + path.sep);
}

function declarationTarget(filename) {
  return filename.endsWith(".js") ? filename.slice(0, -3) + ".d.ts" : filename;
}

function moduleEdges(filename, text) {
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length || source.referencedFiles.length || source.typeReferenceDirectives.length) {
    throw new Error(`Unsupported module syntax: ${filename}`);
  }
  const edges = [];
  const visit = node => {
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      throw new Error(`Unsupported external import-equals: ${filename}`);
    }
    let literal, names, asset = false;
    if (ts.isImportDeclaration(node)) {
      literal = node.moduleSpecifier;
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings) && !node.importClause.name) {
        names = bindings.elements.map(element => (element.propertyName ?? element.name).text);
      }
    } else if (ts.isExportDeclaration(node)) {
      literal = node.moduleSpecifier;
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        names = node.exportClause.elements.map(element => (element.propertyName ?? element.name).text);
      }
    } else if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument)) throw new Error(`Nonliteral module reference: ${filename}`);
      literal = node.argument.literal;
      let qualifier = node.qualifier;
      while (qualifier && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
      if (qualifier && ts.isIdentifier(qualifier)) names = [qualifier.text];
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      literal = node.arguments[0];
      if (!literal) throw new Error(`Nonliteral module reference: ${filename}`);
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL") {
      const base = node.arguments?.[1];
      if (base && ts.isPropertyAccessExpression(base) && base.name.text === "url" && ts.isMetaProperty(base.expression) && base.expression.keywordToken === ts.SyntaxKind.ImportKeyword) {
        literal = node.arguments?.[0];
        asset = true;
        if (!literal) throw new Error(`Nonliteral module reference: ${filename}`);
      }
    }
    if (literal) {
      if (!ts.isStringLiteral(literal)) throw new Error(`Nonliteral module reference: ${filename}`);
      edges.push({ specifier: literal.text, names, asset });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const lastStatement = source.statements.at(-1);
  const trailing = text.slice(lastStatement?.end ?? 0);
  const mapComments = ts.getLeadingCommentRanges(trailing, 0) ?? [];
  for (let index = mapComments.length - 1; index >= 0; index--) {
    const comment = mapComments[index];
    const contents = trailing.slice(comment.pos, comment.end);
    if (contents.startsWith("//# sourceMappingURL=") || contents.startsWith("//@ sourceMappingURL=")) {
      const offset = lastStatement?.end ?? 0;
      text = text.slice(0, offset + comment.pos) + text.slice(offset + comment.end);
    }
  }
  return { edges, text };
}

export async function buildOptionalPackage({ rootDir, compile, fileSystem = fs }) {
  if (typeof compile !== "function") throw new Error("A fresh maintained compiler callback is required");
  const root = path.resolve(rootDir);
  const core = path.join(root, "packages/safe-bash");
  let filesystem = path.join(root, "packages/safe-fs");
  const output = path.join(core, "dist/opt-in");
  await assertSafeOutputDirectory(core, output, {
    lstat: async filename => fileSystem.lstatSync(filename),
    realpath: async filename => fileSystem.realpathSync(filename),
  });
  const observed = new Map();
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const regular = filename => {
    if (!below(root, filename)) throw new Error(`Input outside workspace: ${filename}`);
    let current = root;
    for (const component of path.relative(root, filename).split(path.sep)) {
      current = path.join(current, component);
      const stat = fileSystem.lstatSync(current);
      if (stat.isSymbolicLink() || (current === filename ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())) {
        throw new Error(`Expected nonlink regular single-link input: ${filename}`);
      }
    }
    const bytes = fileSystem.readFileSync(filename);
    const digest = hash(bytes);
    if (observed.has(filename) && observed.get(filename) !== digest) throw new Error(`Input changed: ${filename}`);
    observed.set(filename, digest);
    return bytes;
  };
  const json = filename => JSON.parse(regular(filename).toString());
  const coreManifest = json(path.join(core, "package.json"));
  const publishedPackage = (name, spec) => {
    const at = spec.lastIndexOf("@");
    const version = spec.slice(at + 1);
    if (!spec.startsWith("npm:") || version.split(".").length !== 3 || [...version].some(character => !"0123456789.".includes(character))) throw new Error(`Expected exact published dependency: ${name}`);
    const directory = [path.join(core, "node_modules", name), path.join(root, "node_modules", name)].find(candidate => fileSystem.existsSync(path.join(candidate, "package.json")));
    if (!directory) throw new Error(`Missing published dependency: ${name}`);
    const manifest = json(path.join(directory, "package.json"));
    if (manifest.name !== spec.slice(4, at) || manifest.version !== version) throw new Error(`Published dependency mismatch: ${name}`);
    return { directory, manifest };
  };
  const filesystemSpec = coreManifest.devDependencies?.["@poe-code/safe-fs"] && publishedSpec(coreManifest.devDependencies["@poe-code/safe-fs"]);
  const publicFilesystem = coreManifest.dependencies?.["@poe-platform/safe-fs"] && publishedSpec(coreManifest.dependencies["@poe-platform/safe-fs"]);
  if (publicFilesystem) {
    if (filesystemSpec !== (publicFilesystem.startsWith("npm:") ? publicFilesystem : "npm:@poe-platform/safe-fs@" + publicFilesystem)) throw new Error("Filesystem aliases must share the selected public pin");
    filesystem = publishedPackage("@poe-platform/safe-fs", filesystemSpec).directory;
  } else if (filesystemSpec?.startsWith("npm:")) filesystem = publishedPackage("@poe-code/safe-fs", filesystemSpec).directory;
  const fsManifest = json(path.join(filesystem, "package.json"));
  const peers = {
    "@poe-platform/safe-bash": coreManifest.version,
    "@poe-platform/safe-fs": filesystemSpec?.startsWith("npm:") ? fsManifest.version : filesystemSpec,
    yaml: coreManifest.peerDependencies?.yaml,
  };
  const yamlOptional = coreManifest.peerDependenciesMeta?.yaml?.optional === true;
  for (const peer of ["@poe-platform/safe-bash", "@poe-platform/safe-fs"]) {
    if (typeof peers[peer] !== "string" || !peers[peer]) throw new Error(`Missing public peer: ${peer}`);
  }
  const configPath = path.join(core, "tsconfig.optional.json");
  const config = ts.readConfigFile(configPath, filename => regular(filename).toString());
  const parsed = ts.parseJsonConfigFileContent(config.config, {
    useCaseSensitiveFileNames: true,
    readDirectory: () => { throw new Error("Optional compilation must declare explicit roots"); },
    fileExists: filename => fileSystem.existsSync(filename),
    readFile: filename => regular(filename).toString(),
  }, core, undefined, configPath);
  if (config.error || parsed.errors.length || parsed.fileNames.length !== 1 ||
      parsed.fileNames[0] !== path.join(core, "src/optional.ts") ||
      parsed.options.rootDir !== path.join(core, "src") || parsed.options.outDir !== path.join(core, "dist") ||
      !parsed.options.declaration || parsed.options.noEmit || parsed.options.emitDeclarationOnly) {
    throw new Error("Compilation must match the declared optional config");
  }
  const dist = parsed.options.outDir;
  const entry = path.relative(parsed.options.rootDir, parsed.fileNames[0]).slice(0, -3);
  const roots = [`${entry}.js`, `${entry}.d.ts`];
  const exclusions = (coreManifest.files ?? []).filter(value => value.startsWith("!")).map(value => {
    const relative = value.slice(1);
    const filename = path.resolve(core, relative);
    if (path.isAbsolute(relative) || glob.isDynamicPattern(relative) || !below(dist, filename)) {
      throw new Error(`Unsupported package file exclusion: ${value}`);
    }
    return filename;
  });
  const optionalOwned = filename => exclusions.some(excluded => filename === excluded || below(excluded, filename));
  const compilation = await compile({ root: core, profile: "optional", fileSystem });
  if (compilation?.status !== 0 || !Array.isArray(compilation.rootNames) || !Array.isArray(compilation.emittedFiles)) {
    throw new Error("Successful maintained compilation required");
  }
  if (compilation.rootNames.length !== 1 || compilation.rootNames[0] !== parsed.fileNames[0]) {
    throw new Error("Compilation must match the declared optional config");
  }
  if (!compilation.inputHashes || !compilation.emittedHashes ||
      !compilation.inputHashes[parsed.fileNames[0]] || !compilation.inputHashes[configPath] ||
      compilation.emittedFiles.some(filename => !compilation.emittedHashes[filename])) {
    throw new Error("Missing compilation byte binding");
  }
  for (const bindings of [compilation.inputHashes, compilation.emittedHashes]) {
    for (const [filename, digest] of Object.entries(bindings)) {
      if (hash(regular(filename)) !== digest) throw new Error(`Input changed: ${filename}`);
    }
  }
  for (const filename of observed.keys()) regular(filename);
  const emitted = new Set(compilation.emittedFiles);
  const profiles = coreManifest.poeCode?.integration?.privateWorkspaces ?? {};
  const implementations = new Map();
  const implementation = name => {
    if (implementations.has(name)) return implementations.get(name);
    const profile = profiles[name];
    const spec = coreManifest.devDependencies?.[name];
    if (profile && spec?.startsWith("npm:")) {
      const value = { ...publishedPackage(name, spec), profile };
      if (value.manifest.type !== "module") throw new Error(`Optional implementation requires ESM: ${name}`);
      implementations.set(name, value);
      return value;
    }
    if (!profile || name.includes("/") || !name.startsWith("safe-bash-") || coreManifest.devDependencies?.[name] !== "*") throw new Error(`Unadmitted private implementation: ${name}`);
    const directory = path.join(root, "packages", name);
    const manifest = json(path.join(directory, "package.json"));
    if (manifest.name !== name || manifest.private !== true || manifest.type !== "module" || manifest.version !== profile.version ||
        !isDeepStrictEqual(manifest.dependencies ?? {}, profile.dependencies) || !isDeepStrictEqual(manifest.devDependencies ?? {}, profile.devDependencies) ||
        !isDeepStrictEqual(manifest.peerDependencies ?? {}, profile.peerDependencies ?? {}) || !isDeepStrictEqual(manifest.peerDependenciesMeta ?? {}, profile.peerDependenciesMeta ?? {}) ||
        Object.keys(manifest.optionalDependencies ?? {}).length || Object.entries(manifest.peerDependencies ?? {}).some(([peer, range]) => manifest.peerDependenciesMeta?.[peer]?.optional !== true || coreManifest.peerDependencies?.[peer] !== range || coreManifest.peerDependenciesMeta?.[peer]?.optional !== true)) throw new Error(`Private optional profile mismatch: ${name}`);
    const value = { directory, manifest, profile };
    implementations.set(name, value);
    return value;
  };
  const privateRoute = (name, route, declaration) => {
    const owner = implementation(name);
    const pair = owner.manifest.exports?.[route];
    if (typeof pair?.import !== "string" || !pair.import.startsWith("./dist/") || pair.types !== pair.import.slice(0, -3) + ".d.ts" || Object.keys(pair).some(key => key !== "types" && key !== "import")) throw new Error(`Invalid private optional route: ${name}${route}`);
    const source = path.resolve(owner.directory, declaration ? pair.types : pair.import);
    if (!below(path.join(owner.directory, "dist"), source)) throw new Error(`Private optional route escapes dist: ${name}${route}`);
    return { owner, source };
  };
  const optionalSource = (filename, declaration) => {
    for (const [name, profile] of Object.entries(profiles)) for (const [route, target] of Object.entries(profile.optionalModules ?? {})) {
      if (coreManifest.devDependencies?.[name]?.startsWith("npm:")) continue;
      if (typeof target !== "string" || !target.startsWith("./dist/") || !target.endsWith(".js")) throw new Error(`Invalid optional module target: ${name}`);
      const destination = path.resolve(core, declaration ? declarationTarget(target) : target);
      if (!below(dist, destination) || !optionalOwned(destination)) throw new Error(`Private optional module must retain optional ownership: ${target}`);
      if (destination === filename) return { ...privateRoute(name, route, declaration), name };
    }
  };
  const publicImports = new Set();
  const requirePeer = specifier => {
    const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
    if (typeof peers[name] !== "string" || !peers[name]) throw new Error(`Undeclared peer import: ${specifier}`);
    publicImports.add(specifier);
    return specifier;
  };
  const routes = (owner, declaration) => Object.entries(owner.exports ?? {}).map(([key, value]) => {
    let target = value;
    while (target && typeof target === "object" && !Array.isArray(target)) {
      target = declaration && target.types !== undefined ? target.types : target.import ?? target.default;
    }
    return { key, target };
  }).filter(route => typeof route.target === "string");
  const publicRoute = (owner, directory, filename, declaration) => {
    for (const { key, target } of routes(owner, declaration).sort((left, right) => Number(left.key.includes("*")) - Number(right.key.includes("*")))) {
      const absolute = path.resolve(directory, target);
      const parts = absolute.split("*");
      let route;
      if (parts.length === 1 && absolute === filename) route = key;
      else if (parts.length === 2 && key.split("*").length === 2 && filename.startsWith(parts[0]) && filename.endsWith(parts[1])) {
        route = key.replace("*", filename.slice(parts[0].length, filename.length - parts[1].length));
      }
      if (route) {
        if (!target.startsWith("./dist/") || !below(path.join(directory, "dist"), filename)) throw new Error(`Invalid public target: ${target}`);
        regular(filename);
        return route === "." ? "" : route.slice(1);
      }
    }
  };
  const supportBinding = (filename, names, declaration) => {
    const target = coreManifest.exports?.["./optional-host"]?.[declaration ? "types" : "import"];
    if (!target || !names?.length || !target.startsWith("./dist/")) return false;
    const support = path.resolve(core, target);
    if (!below(dist, support) || optionalOwned(support)) return false;
    const source = ts.createSourceFile(support, regular(support).toString(), ts.ScriptTarget.Latest, true);
    const provided = new Set();
    for (const statement of source.statements) {
      if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
      const from = path.resolve(path.dirname(support), statement.moduleSpecifier.text);
      if (statement.moduleSpecifier.text !== filename && (declaration ? declarationTarget(from) : from) !== filename) continue;
      for (const element of statement.exportClause.elements) {
        if (!element.propertyName || element.propertyName.text === element.name.text) provided.add(element.name.text);
      }
    }
    if (names.every(name => provided.has(name))) {
      if (path.isAbsolute(filename)) regular(filename);
      return true;
    }
    return false;
  };
  const pending = roots.map(name => ({ filename: path.join(dist, name), asset: false }));
  const selected = new Map();
  const privateReference = (specifier, names, declaration) => {
    const name = Object.keys(profiles).find(name => specifier === name || specifier.startsWith(name + "/"));
    if (!name) return;
    const profile = profiles[name];
    const route = specifier === name ? "." : "." + specifier.slice(name.length);
    if (profile.optionalModules?.[route]) {
      if (coreManifest.devDependencies?.[name]?.startsWith("npm:")) {
        const { source } = privateRoute(name, route, declaration);
        regular(source);
        return specifier;
      }
      const target = path.resolve(core, declaration ? declarationTarget(profile.optionalModules[route]) : profile.optionalModules[route]);
      optionalSource(target, declaration);
      pending.push({ filename: target, asset: false });
      return target;
    }
    if (profile.publicAlias) {
      const publicName = profile.publicAlias + specifier.slice(name.length);
      if (!publicName.startsWith("@poe-platform/safe-bash/")) throw new Error(`Invalid private public alias: ${name}`);
      const key = "." + publicName.slice("@poe-platform/safe-bash".length);
      let resolved;
      for (const route of routes(coreManifest, declaration)) {
        const parts = route.key.split("*");
        if (route.key === key) resolved = path.resolve(core, route.target);
        else if (parts.length === 2 && key.startsWith(parts[0]) && key.endsWith(parts[1])) resolved = path.resolve(core, route.target.replace("*", key.slice(parts[0].length, key.length - parts[1].length)));
      }
      if (!resolved || optionalOwned(resolved) || publicRoute(coreManifest, core, resolved, declaration) === undefined) throw new Error(`Unexported private public alias: ${publicName}`);
      return requirePeer(publicName);
    }
    const host = path.resolve(core, coreManifest.exports?.["./optional-host"]?.[declaration ? "types" : "import"] ?? "");
    for (const edge of moduleEdges(host, regular(host).toString()).edges) {
      if (edge.specifier === specifier && supportBinding(specifier, names, declaration)) return requirePeer("@poe-platform/safe-bash/optional-host");
      if (!edge.specifier.startsWith(".")) continue;
      const target = declaration ? declarationTarget(path.resolve(path.dirname(host), edge.specifier)) : path.resolve(path.dirname(host), edge.specifier);
      if (moduleEdges(target, regular(target).toString()).edges.some(reference => reference.specifier === specifier) && supportBinding(target, names, declaration)) return requirePeer("@poe-platform/safe-bash/optional-host");
    }
    throw new Error(`Unmapped private optional reference: ${specifier}`);
  };
  while (pending.length) {
    const { filename, asset } = pending.pop();
    if (selected.has(filename)) continue;
    if (!below(dist, filename) || !optionalOwned(filename)) throw new Error(`Not optional-owned: ${filename}`);
    if (emitted.has(filename) && (filename.endsWith(".js.map") || filename.endsWith(".d.ts.map"))) throw new Error(`Compiler map assets are not published: ${filename}`);
    const module = filename.endsWith(".js") || filename.endsWith(".d.ts");
    const declaration = filename.endsWith(".d.ts");
    const privateInput = module && optionalSource(filename, declaration);
    if (module && !emitted.has(filename) && !privateInput) throw new Error(`Not in successful compiler output: ${filename}`);
    if (!module && !asset) throw new Error(`Unsupported module target: ${filename}`);
    const source = !module && !emitted.has(filename) ? path.join(parsed.options.rootDir, path.relative(dist, filename)) : filename;
    let contents = regular(privateInput ? privateInput.source : source);
    selected.set(filename, contents);
    if (!module) continue;
    const parsedModule = moduleEdges(filename, contents.toString());
    const replacements = new Map();
    for (const edge of parsedModule.edges) {
      let { specifier } = edge;
      if (privateInput && specifier.startsWith(".")) {
        const target = declaration ? declarationTarget(path.resolve(path.dirname(privateInput.source), specifier)) : path.resolve(path.dirname(privateInput.source), specifier);
        if (below(path.join(filesystem, "dist"), target)) {
          const route = publicRoute(fsManifest, filesystem, target, declaration);
          if (route === undefined) throw new Error(`Unexported private optional dependency: ${specifier}`);
          specifier = "@poe-platform/safe-fs" + route;
        } else {
          const name = path.relative(path.join(root, "packages"), target).split(path.sep)[0];
          if (!Object.hasOwn(profiles, name)) throw new Error(`Unexported private optional dependency: ${specifier}`);
          const owner = implementation(name);
          if (!below(path.join(owner.directory, "dist"), target)) throw new Error(`Unexported private optional dependency: ${specifier}`);
          const route = Object.entries(owner.manifest.exports).find(([, pair]) => {
            const relative = declaration ? pair.types : pair.import;
            return typeof relative === "string" && path.resolve(owner.directory, relative) === target;
          })?.[0];
          if (!route) throw new Error(`Unexported private optional dependency: ${specifier}`);
          specifier = name + (route === "." ? "" : route.slice(1));
        }
      }
      let replacement = specifier;
      const privateTarget = privateReference(specifier, edge.names, declaration);
      if (privateTarget) {
        if (edge.asset) throw new Error(`Unsupported private optional asset: ${specifier}`);
        if (below(dist, privateTarget)) {
          replacement = path.relative(path.dirname(filename), privateTarget).split(path.sep).join("/");
          if (declaration && replacement.endsWith(".d.ts")) replacement = replacement.slice(0, -5) + ".js";
          if (!replacement.startsWith(".")) replacement = "./" + replacement;
        } else replacement = privateTarget;
      } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
        let target = path.resolve(path.dirname(filename), specifier);
        if (declaration && !edge.asset) target = declarationTarget(target);
        if (!below(dist, target)) throw new Error(`Module escapes core output: ${specifier}`);
        if (optionalOwned(target)) pending.push({ filename: target, asset: edge.asset });
        else {
          if (edge.asset) throw new Error(`Unmapped core asset: ${specifier}`);
          const route = publicRoute(coreManifest, core, target, declaration);
          if (supportBinding(target, edge.names, declaration)) replacement = requirePeer("@poe-platform/safe-bash/optional-host");
          else if (route !== undefined) replacement = requirePeer("@poe-platform/safe-bash" + route);
          else throw new Error(`Unmapped core boundary: ${filename} -> ${specifier}`);
        }
      } else if (specifier.startsWith("node:") && builtinModules.includes(specifier.slice(5))) {
        if (edge.asset) throw new Error(`Unsupported asset reference: ${specifier}`);
      } else {
        if (edge.asset) throw new Error(`Unsupported asset reference: ${specifier}`);
        const aliases = ["poe-code/safe-fs", "@poe-code/safe-fs", "@poe-platform/safe-fs", "@poe-platform/safe-bash"];
        const alias = aliases.find(name => specifier === name || specifier.startsWith(name + "/"));
        if (alias) {
          const isCore = alias === "@poe-platform/safe-bash";
          const owner = isCore ? coreManifest : fsManifest;
          const directory = isCore ? core : filesystem;
          const key = "." + specifier.slice(alias.length);
          let resolved;
          for (const route of routes(owner, declaration)) {
            const parts = route.key.split("*");
            if (route.key === key) resolved = path.resolve(directory, route.target);
            else if (parts.length === 2 && key.startsWith(parts[0]) && key.endsWith(parts[1])) resolved = path.resolve(directory, route.target.replace("*", key.slice(parts[0].length, key.length - parts[1].length)));
          }
          if (!resolved || (isCore && optionalOwned(resolved)) || publicRoute(owner, directory, resolved, declaration) === undefined) throw new Error(`Unexported peer route: ${specifier}`);
          replacement = requirePeer((isCore ? "@poe-platform/safe-bash" : "@poe-platform/safe-fs") + specifier.slice(alias.length));
        } else {
          if (specifier !== "yaml" || !yamlOptional) throw new Error(`Unmapped external import: ${specifier}`);
          requirePeer(specifier);
        }
      }
      if (replacements.has(edge.specifier) && replacements.get(edge.specifier) !== replacement) throw new Error(`Ambiguous module boundary: ${edge.specifier}`);
      replacements.set(edge.specifier, replacement);
    }
    contents = Buffer.from(rewriteModuleSpecifiers(filename, parsedModule.text, specifier => replacements.get(specifier) ?? specifier));
    selected.set(filename, contents);
  }
  const entrypoints = new Map();
  const commandEntries = [...new Set(routes(coreManifest, false)
    .filter(route => (route.target.startsWith("./dist/opt-in/entrypoints/") || /^\/[a-z0-9-]+$/.test(route.key.slice(1)) && route.target === `./dist/${route.key.slice(2)}.js`) && route.target.endsWith(".js"))
    .map(route => path.basename(route.target, ".js")))];
  const printer = ts.createPrinter();
  for (const extension of [".js", ".d.ts"]) {
    const filename = path.join(dist, "optional" + extension);
    const source = ts.createSourceFile(filename, selected.get(filename).toString(), ts.ScriptTarget.Latest, true);
    const original = ts.createSourceFile(filename, regular(filename).toString(), ts.ScriptTarget.Latest, true);
    for (const [index, statement] of source.statements.entries()) {
      if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const origin = original.statements[index];
      if (!ts.isExportDeclaration(origin) || !origin.moduleSpecifier || !ts.isStringLiteral(origin.moduleSpecifier)) continue;
      const parts = origin.moduleSpecifier.text.split("/");
      const name = parts[1] === "commands" || parts[1] === "fs" ? parts[2] : parts[1] === "shell" && parts[2] === "extensions" ? parts[3] : parts[0]?.startsWith("safe-bash-command-") && commandEntries.includes(parts[0].slice("safe-bash-command-".length)) ? parts[0].slice("safe-bash-command-".length) : undefined;
      const groups = new Map();
      if (name) groups.set(name, statement.getText(source));
      else if (["./index.js", "./core.js"].includes(origin.moduleSpecifier.text) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        // Core-owned commands and extensions retain their declared optional aliases.
        // Derive each family from its public factories, plugin and type names.
        for (const command of commandEntries) {
          const title = command[0].toUpperCase() + command.slice(1);
          const elements = statement.exportClause.elements.filter(element => {
            const symbol = element.name.text;
            return [command + "Commands", command + "Extension", "create" + title + "Command", "create" + title + "Commands"].includes(symbol)
              || symbol.startsWith(title) && symbol[title.length] !== undefined
                && symbol[title.length] !== symbol[title.length].toLowerCase();
          });
          if (!elements.length) continue;
          const declaration = ts.factory.updateExportDeclaration(statement, statement.modifiers, statement.isTypeOnly,
            ts.factory.updateNamedExports(statement.exportClause, elements), statement.moduleSpecifier, statement.attributes);
          groups.set(command, printer.printNode(ts.EmitHint.Unspecified, declaration, source));
        }
      }
      for (const [entryName, contents] of groups) {
        const target = path.join(dist, "entrypoints", entryName + extension);
        const text = rewriteModuleSpecifiers(filename, contents, reference => reference.startsWith("./") ? "../" + reference.slice(2) : reference);
        entrypoints.set(target, (entrypoints.get(target) ?? "") + text + "\n");
      }
    }
  }
  for (const [filename, text] of entrypoints) selected.set(filename, Buffer.from(text));
  const files = [...selected.keys()].map(filename => path.relative(dist, filename)).sort();
  const inspectOutput = directory => {
    if (!fileSystem.existsSync(directory)) return;
    if (!fileSystem.lstatSync(directory).isDirectory() || fileSystem.lstatSync(directory).isSymbolicLink()) throw new Error(`Unsafe output directory: ${directory}`);
    for (const name of fileSystem.readdirSync(directory)) {
      const filename = path.join(directory, name);
      const stat = fileSystem.lstatSync(filename);
      if (stat.isSymbolicLink()) throw new Error(`Unsafe output member: ${filename}`);
      if (stat.isDirectory()) inspectOutput(filename);
      else {
        if (stat.nlink !== 1) throw new Error(`Expected single-link output: ${filename}`);
        if (!stat.isFile() || !files.includes(path.relative(output, filename))) throw new Error(`Unexpected existing output member: ${filename}`);
      }
    }
  };
  inspectOutput(output);
  for (const filename of observed.keys()) regular(filename);
  for (const [filename, contents] of selected) {
    const target = path.join(output, path.relative(dist, filename));
    fileSystem.mkdirSync(path.dirname(target), { recursive: true });
    fileSystem.writeFileSync(target, contents);
  }
  return { status: 0, files, emittedFiles: files.map(filename => path.join(output, filename)), peerImports: [...publicImports].sort(), compilerMaps: "omitted after specifier rewriting" };
}
