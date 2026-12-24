import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import semver from "semver";
import { rewriteModuleSpecifiers } from "../../../scripts/module-specifiers.mjs";
import { publishedSpec } from "./build.mjs";
import { consumerGroups, currentSourceConsumerGroups, negativeGroups, ownerPath } from "../tests/plugins/qualified-current-release/consumers.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const typeRoots = dirname(dirname(createRequire(import.meta.url).resolve("@types/node/package.json")));
const within = (directory, path) => {
  const local = relative(directory, path);
  return local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
};

export function createBuiltPackageBinding(root) {
  const metadata = readFileSync(join(root, "package.json")), declarations = new Map();
  const walk = directory => {
    for (const name of readdirSync(join(root, directory))) {
      const path = join(directory, name), stat = lstatSync(join(root, path));
      assert.equal(stat.isSymbolicLink(), false, `candidate build must use regular files: ${path}`);
      if (stat.isDirectory()) walk(path);
      else if (/\.d\.(?:ts|mts|cts)$/u.test(name)) declarations.set(path, sha256(readFileSync(join(root, path))));
    }
  };
  assert.equal(lstatSync(join(root, "dist")).isSymbolicLink(), false, "candidate dist must not redirect to another build");
  walk("dist");
  assert.ok(declarations.size > 0, "candidate declarations are missing");
  const manifest = JSON.parse(metadata);
  return { name: manifest.name, metadataSha256: sha256(metadata), exports: manifest.exports, declarations };
}

function nodeTypeTarget(entry) {
  if (typeof entry === "string" || entry === null) return entry;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  for (const [condition, value] of Object.entries(entry)) {
    if (!["types", "node", "import", "default"].includes(condition)) continue;
    const target = nodeTypeTarget(value);
    if (target !== undefined) return target;
  }
}

function declaredTypePath(specifier, binding) {
  const name = binding.name ?? "@poe-platform/safe-bash";
  const key = specifier === name ? "." : `.${specifier.slice(name.length)}`;
  if (binding.exports[key]) return nodeTypeTarget(binding.exports[key].types);
  for (const [pattern, entry] of Object.entries(binding.exports)) {
    const parts = pattern.split("*");
    if (parts.length === 2 && key.startsWith(parts[0]) && key.endsWith(parts[1])) {
      return nodeTypeTarget(entry.types)?.replace("*", key.slice(parts[0].length, key.length - parts[1].length));
    }
  }
}

export function publicDeclarationEntries(binding) {
  const entries = new Map();
  for (const [route, entry] of Object.entries(binding.exports)) {
    const target = nodeTypeTarget(entry.types);
    assert.ok(typeof target === "string" && target.startsWith("./dist/"), `public export requires a built declaration: ${route}`);
    const routeParts = route.split("*"), targetParts = target.slice(2).split("*");
    assert.ok(routeParts.length <= 2 && targetParts.length === routeParts.length, `public export wildcard must match its declaration target: ${route}`);
    if (routeParts.length === 1) {
      assert.ok(binding.declarations.has(target.slice(2)), `public export is outside the authenticated declarations: ${route}`);
      entries.set(route, target.slice(2));
      continue;
    }
    const matches = [...binding.declarations.keys()].filter(path => path.startsWith(targetParts[0]) && path.endsWith(targetParts[1]));
    assert.ok(matches.length > 0, `public wildcard has no authenticated declarations: ${route}`);
    for (const path of matches) {
      const selector = routeParts[0] + path.slice(targetParts[0].length, path.length - targetParts[1].length) + routeParts[1];
      if (!Object.hasOwn(binding.exports, selector)) entries.set(selector, path);
    }
  }
  return entries;
}

export function stageConsumerDependencies(root, temporary, packageRoots, artifactRoots = []) {
  // Standalone packaging selects direct dependency ranges at repository scope.
  const repository = resolve(root, "../..");
  const overrides = JSON.parse(readFileSync(join(repository, "package.json"), "utf8")).overrides ?? {};
  const supplied = new Map(packageRoots.map(directory => {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    return [manifest.name, manifest];
  }));
  const metadataFor = source => {
    const metadata = join(source, "package.json"), metadataStat = lstatSync(metadata);
    assert.ok(metadataStat.isFile() && !metadataStat.isSymbolicLink() && metadataStat.size <= 1024 * 1024, "dependency metadata must be a bounded regular file");
    return JSON.parse(readFileSync(metadata, "utf8"));
  };
  const artifacts = new Map();
  for (const directory of artifactRoots) {
    const manifest = metadataFor(directory);
    assert.equal(typeof manifest.name, "string", "artifact dependency name must be declared");
    const name = basename(dirname(directory)).startsWith("@") ? basename(dirname(directory)) + "/" + basename(directory) : basename(directory);
    assert.equal(artifacts.has(name), false, "duplicate artifact dependency name");
    artifacts.set(name, realpathSync(directory));
    if (!artifacts.has(manifest.name)) artifacts.set(manifest.name, realpathSync(directory));
  }
  const staged = new Map();
  const stage = (name, range, origin, parent, ancestors) => {
    const specifier = publishedSpec(typeof overrides[name] === "string" ? overrides[name] : range);
    const identity = specifier.startsWith("npm:") ? specifier.slice(4, specifier.lastIndexOf("@")) : name;
    range = specifier.startsWith("npm:") ? specifier.slice(specifier.lastIndexOf("@") + 1) : specifier;
    const parts = name.split("/");
    assert.ok((parts.length === 1 || parts.length === 2 && parts[0].startsWith("@"))
      && parts.every(part => part && part !== "." && part !== "..") && !name.includes("\\"), "invalid declaration dependency name");
    if (supplied.has(name)) {
      assert.ok(semver.satisfies(supplied.get(name).version, range), `supplied dependency version does not satisfy ${name}@${range}`);
      return;
    }
    const artifact = artifacts.get(name);
    let source = origin === repository ? artifact : undefined;
    for (const base of new Set([origin, repository])) {
      if (source) break;
      let search = base;
      while (true) {
        if (existsSync(join(search, "node_modules", name, "package.json"))) {
          source = realpathSync(join(search, "node_modules", name));
          break;
        }
        const next = dirname(search);
        if (next === search) break;
        search = next;
      }
      source ??= artifact;
    }
    assert.ok(source, `declared consumer dependency is not installed: ${name}`);
    const manifest = metadataFor(source);
    assert.equal(manifest.name, identity, "installed declaration dependency identity changed");
    assert.ok(semver.satisfies(manifest.version, range), `installed dependency version does not satisfy ${name}@${range}`);
    if (ancestors.get(name) === source) return;
    const directory = join(source === artifact ? temporary : parent, "node_modules", name);
    const previous = staged.get(directory);
    if (previous) {
      assert.equal(previous.source, source, `conflicting declaration dependency: ${name}`);
      return;
    }
    const files = new Map();
    const copyDeclarations = local => {
      for (const entry of readdirSync(join(source, local))) {
        if (entry === "node_modules") continue;
        const path = join(local, entry), filename = join(source, path), stat = lstatSync(filename);
        if (stat.isDirectory()) copyDeclarations(path);
        else if (entry === "package.json" || /\.d\.(?:ts|mts|cts)$/u.test(entry)) {
          assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024, `dependency declaration must be a bounded regular file: ${filename}`);
          const bytes = readFileSync(filename);
          mkdirSync(dirname(join(directory, path)), { recursive: true });
          writeFileSync(join(directory, path), bytes);
          files.set(path, sha256(bytes));
        }
      }
    };
    copyDeclarations("");
    staged.set(directory, { name, directory, source, files });
    const nextAncestors = new Map(ancestors).set(name, source);
    for (const [dependency, requested] of Object.entries(manifest.dependencies ?? {})) stage(dependency, requested, source, directory, nextAncestors);
  };
  for (const manifest of supplied.values()) {
    for (const [name, range] of Object.entries(manifest.dependencies ?? {})) stage(name, range, repository, temporary, new Map());
  }
  return [...staged.values()].map(({ name, directory, files }) => ({ name, directory, files }));
}

export function copyConsumerDependencies(dependencies, sourceRoot, destinationRoot) {
  return dependencies.map(dependency => {
    assert.ok(within(join(sourceRoot, "node_modules"), dependency.directory), "dependency must belong to the staged installation");
    const directory = join(destinationRoot, relative(sourceRoot, dependency.directory));
    for (const [path, expected] of dependency.files) {
      const source = join(dependency.directory, path), destination = join(directory, path);
      assert.ok(within(dependency.directory, source) && within(directory, destination), "dependency declaration path must stay within its package");
      const stat = lstatSync(source);
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024, `dependency declaration must be a bounded regular file: ${source}`);
      const bytes = readFileSync(source);
      assert.equal(sha256(bytes), expected, `dependency declaration bytes changed: ${source}`);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, bytes);
    }
    return { ...dependency, directory };
  });
}

export async function stageStandaloneConsumerPackage(root, temporary) {
  const input = createBuiltPackageBinding(root);
  const repository = resolve(root, "../..");
  const artifacts = join(temporary, "publication");
  const candidate = join(artifacts, "packages/safe-bash");
  mkdirSync(candidate, { recursive: true });
  // Exercise the owning publication route on copies of this build. The retired
  // workspace bundler cannot package the selected published dependencies.
  writeFileSync(join(artifacts, "package.json"), JSON.stringify({ private: true, type: "module", workspaces: ["packages/safe-bash"] }));
  for (const directory of readdirSync(join(repository, "packages"))) {
    const metadata = join(repository, "packages", directory, "package.json");
    if (!existsSync(metadata)) continue;
    mkdirSync(join(artifacts, "packages", directory), { recursive: true });
    cpSync(metadata, join(artifacts, "packages", directory, "package.json"));
  }
  cpSync(join(root, "dist"), join(candidate, "dist"), { recursive: true });
  cpSync(join(repository, "scripts"), join(artifacts, "scripts"), { recursive: true, filter: filename => lstatSync(filename).isDirectory() || filename.endsWith(".mjs") });
  cpSync(join(root, "scripts"), join(candidate, "scripts"), { recursive: true, filter: filename => lstatSync(filename).isDirectory() || filename.endsWith(".mjs") });
  for (const [source, destination] of [[repository, artifacts], [root, candidate]]) {
    if (!existsSync(join(source, "node_modules"))) continue;
    const dependencies = realpathSync(join(source, "node_modules"));
    cpSync(dependencies, join(destination, "node_modules"), { recursive: true, verbatimSymlinks: true, filter: filename => {
      if (filename === join(dependencies, "@poe-platform/safe-bash")) return false;
      const stat = lstatSync(filename);
      return stat.isDirectory() || stat.isSymbolicLink() || [".json", ".js", ".mjs", ".cjs", ".d.ts", ".d.mts", ".d.cts"].some(extension => filename.endsWith(extension));
    } });
  }
  mkdirSync(join(artifacts, "node_modules/@poe-platform"), { recursive: true });
  if (!existsSync(join(artifacts, "node_modules/@poe-platform/safe-bash"))) {
    symlinkSync("../../packages/safe-bash", join(artifacts, "node_modules/@poe-platform/safe-bash"), "dir");
  }
  execFileSync(process.execPath, ["scripts/isolated-package.mjs", "shared-runtime", "safe-bash"], { cwd: artifacts, stdio: "pipe" });
  execFileSync(process.execPath, ["scripts/package-public.mjs", "safe-bash"], { cwd: artifacts, stdio: "pipe" });
  const filesystemRoot = join(artifacts, "node_modules/@poe-platform/safe-fs");
  const binding = createBuiltPackageBinding(candidate);
  const filesystem = createBuiltPackageBinding(filesystemRoot);
  const candidateManifest = JSON.parse(readFileSync(join(candidate, "package.json"), "utf8"));
  const filesystemManifest = JSON.parse(readFileSync(join(filesystemRoot, "package.json"), "utf8"));
  assert.equal(candidateManifest.dependencies[filesystem.name], filesystemManifest.version, "standalone filesystem dependency must match its artifact");
  const dependencyArtifacts = readdirSync(join(candidate, "node_modules")).flatMap(name => {
    const directory = join(candidate, "node_modules", name);
    return name.startsWith("@") ? readdirSync(directory).map(child => join(directory, child)) : [directory];
  }).filter(directory => existsSync(join(directory, "package.json")));
  binding.dependencies = stageConsumerDependencies(root, temporary, [candidate, filesystemRoot], dependencyArtifacts);
  binding.publicAliases = ["virtual-bash"];
  binding.filesystem = { ...filesystem, directory: filesystemRoot, version: filesystemManifest.version,
    publicAliases: ["poe-code/safe-fs", "@poe-code/safe-fs"], publicEntries: new Map(), privateEntries: new Map() };
  const paths = {};
  for (const [route, target] of publicDeclarationEntries(binding)) {
    for (const name of [binding.name, ...binding.publicAliases]) paths[name + (route === "." ? "" : route.slice(1))] = [resolve(candidate, target)];
  }
  for (const [route, target] of publicDeclarationEntries(filesystem)) {
    for (const name of [filesystem.name, ...binding.filesystem.publicAliases]) {
      const specifier = name + (route === "." ? "" : route.slice(1));
      binding.filesystem.publicEntries.set(specifier, target);
      paths[specifier] = [resolve(filesystemRoot, target)];
    }
  }
  const filesystemScope = existsSync(join(filesystemRoot, "dist/package.json")) ? join(filesystemRoot, "dist") : filesystemRoot;
  const filesystemPolicy = JSON.parse(readFileSync(join(filesystemScope, "package.json"), "utf8"));
  for (const [specifier, entry] of Object.entries(filesystemPolicy.imports ?? {})) {
    let target = nodeTypeTarget(entry);
    assert.equal(typeof target, "string", `filesystem private type mapping is missing: ${specifier}`);
    for (const [runtime, declaration] of [[".js", ".d.ts"], [".mjs", ".d.mts"], [".cjs", ".d.cts"]]) {
      if (target.endsWith(runtime)) target = target.slice(0, -runtime.length) + declaration;
    }
    const declaration = relative(filesystemRoot, resolve(filesystemScope, target));
    assert.ok(filesystem.declarations.has(declaration), `filesystem private mapping is outside the authenticated declarations: ${specifier}`);
    binding.filesystem.privateEntries.set(specifier, declaration);
  }
  for (const dependency of binding.dependencies) {
    if (dependency.directory !== join(temporary, "node_modules", dependency.name)) continue;
    const metadata = JSON.parse(readFileSync(join(dependency.directory, "package.json"), "utf8"));
    for (const [route, entry] of Object.entries(metadata.exports ?? {})) {
      const target = nodeTypeTarget(entry);
      if (target) paths[dependency.name + (route === "." ? "" : route.slice(1))] = [resolve(dependency.directory, target)];
    }
  }
  const current = createBuiltPackageBinding(root);
  assert.equal(current.metadataSha256, input.metadataSha256, "workspace metadata changed during artifact qualification");
  assert.deepEqual(current.declarations, input.declarations, "workspace declarations changed during artifact qualification");
  return { candidate, binding, paths, input, qualification: "Owning public packaging route applied to the current build and selected published dependencies; declaration checks only." };
}

function installedPeer(packageRoot, binding) {
  let directory = packageRoot;
  while (true) {
    const target = join(directory, "node_modules", binding.name);
    if (existsSync(join(target, "package.json"))) return realpathSync(target);
    const parent = resolve(directory, "..");
    assert.notEqual(parent, directory, "required canonical peer is not installed");
    directory = parent;
  }
}

function assertPeerResolution(specifier, target, importer, peerRoot, binding) {
  const publicImport = [binding.name, ...binding.publicAliases ?? []].some(name => specifier === name || specifier.startsWith(`${name}/`));
  const fromPeer = importer && existsSync(importer) && binding.declarations.has(relative(peerRoot, realpathSync(importer)));
  const privateImport = specifier.startsWith("#");
  const peerTarget = binding.declarations.has(relative(peerRoot, target)) || within(peerRoot, target);
  if (!publicImport && !peerTarget && !(privateImport && binding.privateEntries?.has(specifier))
    && !(fromPeer && (specifier.startsWith(".") || privateImport))) return;
  assert.ok(within(peerRoot, target), `foreign peer declaration/source fallback: ${specifier} -> ${target}`);
  const expected = binding.declarations.get(relative(peerRoot, target));
  assert.ok(expected, `peer resolution is outside the authenticated public closure: ${specifier} -> ${target}`);
  assert.equal(sha256(readFileSync(target)), expected, `peer declaration bytes changed: ${target}`);
  if (privateImport) {
    assert.ok(fromPeer, `private policy must originate in a peer declaration: ${specifier}`);
    const declared = binding.privateEntries?.get(specifier);
    assert.equal(typeof declared, "string", `unadmitted peer private type mapping: ${specifier}`);
    assert.equal(target, resolve(peerRoot, declared), `peer policy selected the wrong declaration: ${specifier}`);
  }
  if (publicImport) {
    const declared = binding.publicEntries.get(specifier);
    assert.equal(typeof declared, "string", `unadmitted peer public subpath: ${specifier}`);
    assert.equal(target, resolve(peerRoot, declared), `peer subpath selected the wrong declaration: ${specifier}`);
  }
}

function assertCandidateResolutions(stdout, installed, binding, filesystemRoot) {
  const packageRoot = realpathSync(installed), dist = join(packageRoot, "dist");
  const actual = createBuiltPackageBinding(packageRoot);
  assert.equal(actual.metadataSha256, binding.metadataSha256, "candidate package metadata changed");
  assert.deepEqual(actual.declarations, binding.declarations, "candidate declaration bytes or file set changed");
  const dependency = binding.filesystem;
  const peerRoot = dependency && (filesystemRoot ?? installedPeer(packageRoot, dependency));
  if (peerRoot) assert.equal(sha256(readFileSync(join(peerRoot, "package.json"))), dependency.metadataSha256, "peer metadata changed");
  const externals = binding.dependencies ?? [];
  const dependencyDirectories = new Map(externals.map(entry => [entry.directory, entry]));
  const dependencyNames = new Set(externals.map(entry => entry.name));
  const dependencyFor = filename => {
    let directory = dirname(resolve(filename));
    while (true) {
      const dependency = dependencyDirectories.get(directory);
      if (dependency) return dependency;
      const parent = dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  };
  for (const external of externals) {
    assert.equal(sha256(readFileSync(join(external.directory, "package.json"))), external.files.get("package.json"), "dependency metadata changed");
  }
  let importer, checked = 0;
  for (const line of stdout.split("\n")) {
    const start = /^======== Resolving module '.*' from '(.*)'\. ========$/u.exec(line);
    if (start) importer = start[1];
    const match = /^======== Module name '(.*)' was successfully resolved to '([^']+)'/u.exec(line);
    if (!match) continue;
    const [, specifier, target] = match;
    const physicalTarget = realpathSync(target);
    if (peerRoot) assertPeerResolution(specifier, physicalTarget, importer, peerRoot, dependency);
    const publicName = [binding.name, ...binding.publicAliases ?? []].find(name => specifier === name || specifier.startsWith(`${name}/`));
    const publicImport = publicName !== undefined;
    const privateImport = binding.privateAliases?.some(name => specifier === name || specifier.startsWith(`${name}/`));
    const localLeaf = (specifier.startsWith("node_modules/@poe-platform/safe-bash/") || specifier.includes("/node_modules/@poe-platform/safe-bash/"));
    const relativeDeclaration = /^\.\.?\//u.test(specifier) && importer && existsSync(importer) && within(dist, realpathSync(importer));
    const external = dependencyFor(physicalTarget);
    const fromExternal = importer && dependencyFor(importer);
    const externalImport = importer && within(dist, importer) && dependencyNames.has(specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/"));
    const hostImport = publicImport || dependency && [dependency.name, ...dependency.publicAliases ?? []]
      .some(name => specifier === name || specifier.startsWith(name + "/"));
    if (external || (fromExternal || externalImport) && !hostImport) {
      assert.ok(external, `foreign dependency declaration/source fallback: ${specifier} -> ${target}`);
      const expected = external.files.get(relative(external.directory, physicalTarget));
      assert.ok(expected, `dependency resolution is outside the authenticated declarations: ${specifier} -> ${target}`);
      assert.equal(sha256(readFileSync(physicalTarget)), expected, `dependency declaration bytes changed: ${target}`);
    }
    if (!publicImport && !privateImport && !localLeaf && !relativeDeclaration && !within(dist, physicalTarget)) continue;
    assert.ok(within(dist, physicalTarget), `foreign candidate declaration/source fallback: ${specifier} -> ${target}`);
    const local = relative(packageRoot, physicalTarget), expected = binding.declarations.get(local);
    assert.ok(expected, `resolution is not an authenticated candidate declaration: ${specifier} -> ${target}`);
    assert.equal(sha256(readFileSync(physicalTarget)), expected, `candidate declaration bytes changed: ${target}`);
    if (publicImport) {
      const declared = declaredTypePath(binding.name + specifier.slice(publicName.length), binding);
      assert.equal(typeof declared, "string", `public subpath has no candidate types export: ${specifier}`);
      assert.equal(physicalTarget, resolve(packageRoot, declared), `public subpath resolved to the wrong candidate export: ${specifier}`);
    }
    checked++;
  }
  assert.ok(checked > 0, "consumer must resolve authenticated candidate declarations");
}

export function assertBuiltConsumerResolution(stdout, consumer, root, binding = createBuiltPackageBinding(root)) {
  assertCandidateResolutions(stdout, join(consumer, "node_modules/@poe-platform/safe-bash"), binding);
}

export function checkSourceConsumerTypes(root, temporary, compile, binding = createBuiltPackageBinding(root), { candidate = root, paths } = {}) {
  const groups = currentSourceConsumerGroups.map(group => {
    const result = { name: group.name, files: group.files, qualification: group.qualification, status: "pending", runtime: "not executed: typecheck-only route" };
    try {
      const filename = join(temporary, `${group.name}.json`);
      writeFileSync(filename, JSON.stringify({
        extends: join(root, "tsconfig.json"),
        compilerOptions: { noEmit: true, skipLibCheck: false, typeRoots: [typeRoots], ...(paths ? { paths } : {}) },
        files: group.files.map(path => join(root, path)), include: [], exclude: [],
      }));
      const checked = compile(`source-consumer-${group.name}`, ["-p", filename, "--traceResolution"]);
      assert.equal(checked.status, 0, `strict current source consumer failed: ${group.name}`);
      assertCandidateResolutions(checked.stdout, candidate, binding, binding.filesystem?.directory);
      result.status = "pass";
    } catch (error) { result.status = "fail"; result.error = error.message; }
    return result;
  });
  return { groups, passed: groups.every(group => group.status === "pass"), qualification: "Exact current .ts public consumers; explicit source fixture helpers are retained. Not isolated packed runtime or provider acceptance." };
}

export function checkCurrentConsumerTypes(root, temporary, compile, binding = createBuiltPackageBinding(root), { candidate = root } = {}) {
  const publicSpecifier = specifier => {
    const filesystem = binding.filesystem;
    if (filesystem) {
      const name = filesystem.publicAliases.find(name => specifier === name || specifier.startsWith(`${name}/`));
      if (name) return filesystem.name + specifier.slice(name.length);
    }
    for (const prefix of ["", "./node_modules/"]) {
      const legacy = prefix + "virtual-bash";
      if (specifier === legacy || specifier.startsWith(legacy + "/")) {
        const suffix = specifier.slice(legacy.length);
        if (suffix.startsWith("/dist/") && candidate !== root) {
          const owner = dirname(declaredTypePath(binding.name, binding));
          return prefix + binding.name + "/" + owner + suffix.slice("/dist".length);
        }
        return prefix + binding.name + suffix;
      }
    }
    return specifier;
  };
  const consumer = join(temporary, "consumer"), installed = join(consumer, "node_modules/@poe-platform/safe-bash");
  mkdirSync(installed, { recursive: true });
  cpSync(join(candidate, "package.json"), join(installed, "package.json"));
  cpSync(join(candidate, "dist"), join(installed, "dist"), { recursive: true });
  const dependency = binding.filesystem;
  if (dependency) {
    const peer = join(consumer, "node_modules", dependency.name);
    mkdirSync(peer, { recursive: true });
    cpSync(join(dependency.directory, "package.json"), join(peer, "package.json"));
    if (existsSync(join(dependency.directory, "dist/package.json"))) {
      mkdirSync(join(peer, "dist"), { recursive: true });
      cpSync(join(dependency.directory, "dist/package.json"), join(peer, "dist/package.json"));
    }
    for (const [path, expected] of dependency.declarations) {
      const source = join(dependency.directory, path);
      assert.equal(sha256(readFileSync(source)), expected, `peer changed before admission: ${path}`);
      mkdirSync(resolve(peer, path, ".."), { recursive: true });
      cpSync(source, join(peer, path));
    }
  }
  // Dependencies must resolve the same filesystem installed for this consumer.
  binding = { ...binding, dependencies: copyConsumerDependencies(binding.dependencies ?? [], temporary, consumer) };
  assert.equal(existsSync(join(installed, "src")), false);
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }));
  const groups = [], negativeTypes = [];
  for (const group of consumerGroups) {
    const result = { name: group.name, files: group.files, status: "pending", runtime: "not executed: typecheck-only route", fixtureImports: "Legacy module specifiers rebound to the candidate package in temporary copies; original fixture bytes retained" };
    groups.push(result);
    try {
      const workspace = join(consumer, group.name); mkdirSync(workspace);
      if (group.localPackage) cpSync(installed, join(workspace, "node_modules/@poe-platform/safe-bash"), { recursive: true });
      const inputs = [...group.files, ...group.companions ?? []].map((path, index) => {
        const name = index < group.files.length ? basename(path) : group.companionNames?.[index - group.files.length] ?? basename(path);
        const target = join(workspace, name); assert.equal(existsSync(target), false, "consumer basename collision");
        cpSync(join(root, path), target); assert.deepEqual(readFileSync(target), readFileSync(join(root, path)));
        writeFileSync(target, rewriteModuleSpecifiers(target, readFileSync(target, "utf8"), publicSpecifier));
        return target;
      });
      const config = JSON.parse(readFileSync(join(root, ownerPath, "tsconfig.consumer.json")));
      Object.assign(config.compilerOptions, { noEmit: true, rootDir: workspace, typeRoots: [typeRoots] });
      config.files = inputs;
      const filename = join(workspace, "tsconfig.json"); writeFileSync(filename, JSON.stringify(config));
      const resolution = compile(`consumer-${group.name}`, ["-p", filename, "--traceResolution"]);
      assert.equal(resolution.status, 0, `strict consumer declarations failed: ${group.name}`);
      assertBuiltConsumerResolution(resolution.stdout, group.localPackage ? workspace : consumer, root, binding);
      result.status = "pass";
    } catch (error) { result.status = "fail"; result.error = error.message; }
  }
  for (const group of negativeGroups) {
    const result = { name: group.name, status: "pending", diagnostics: group.diagnostics }; negativeTypes.push(result);
    try {
      assert.equal(groups.find(positive => positive.name === group.positive)?.status, "pass", "positive consumer must pass first");
      const workspace = join(consumer, group.positive), input = join(workspace, basename(group.path));
      cpSync(join(root, group.path), input);
      writeFileSync(input, rewriteModuleSpecifiers(input, readFileSync(input, "utf8"), publicSpecifier));
      const config = JSON.parse(readFileSync(join(workspace, "tsconfig.json"))); config.files = [input];
      const filename = join(workspace, "negative.json"); writeFileSync(filename, JSON.stringify(config));
      const checked = compile(`negative-${group.name}`, ["-p", filename]);
      assert.equal(checked.status, 1); assert.equal(checked.stderr, "");
      const diagnosticName = basename(group.path).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const normalized = checked.stdout.replaceAll(new RegExp(`^.*?(${diagnosticName}\\()`, "gmu"), "$1");
      assert.equal(normalized, readFileSync(join(root, group.expected), "utf8"), "exact negative diagnostics changed");
      assert.equal([...normalized.matchAll(/error TS\d+:/gu)].length, group.diagnostics);
      result.status = "pass";
    } catch (error) { result.status = "fail"; result.error = error.message; }
  }
  return { scope: "Existing maintained consumer routes; strict types and exact diagnostic negatives only. Zero runtime executions, no provider acceptance.", groups, negativeTypes,
    passed: groups.every(group => group.status === "pass") && negativeTypes.every(group => group.status === "pass") };
}
