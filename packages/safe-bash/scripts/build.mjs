import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import semver from "semver";
import { assertSafeOutputDirectory } from "../../../scripts/guard-package-dist.mjs";
import { loadBoundaries, validateBoundaries } from "./integration-inputs.mjs";
import { assertLiteralInputPath, isHeldInputPath } from "./typecheck-integration-inputs.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);

export function publishedSpec(spec) {
  if (!spec.startsWith("https://registry.npmjs.org/@poe-platform/")) return spec;
  const parts = new URL(spec).pathname.split("/");
  const published = parts.slice(1, 3).join("/");
  const version = parts.at(-1).slice(parts[2].length + 1, -4);
  assert.equal(spec, `https://registry.npmjs.org/${published}/-/${parts[2]}-${version}.tgz`, "Expected an exact npm tarball URL");
  return `npm:${published}@${version}`;
}

function selectConditionalTarget(target, conditions) {
  if (target === null || typeof target === "string") return target;
  if (!target || typeof target !== "object" || Array.isArray(target)) return undefined;
  for (const [condition, value] of Object.entries(target)) {
    if (!conditions.has(condition)) continue;
    const selected = selectConditionalTarget(value, conditions);
    if (selected !== undefined) return selected;
  }
  return undefined;
}

function declarationTools(optional) {
  const nodeTypes = dirname(require.resolve("@types/node/package.json"));
  return {
    typescriptLib: dirname(require.resolve("typescript")),
    nodeTypes,
    undiciTypes: dirname(require.resolve("undici-types/package.json", { paths: [nodeTypes] })),
    ...(optional ? { yaml: dirname(require.resolve("yaml/package.json")) } : {}),
  };
}

function below(root, path) {
  return path === root || path.startsWith(root + sep);
}

function compilerInputs(root, tools, fileSystem, optional, checkCancellation) {
  let boundaries;
  let sourceNames;
  const optionalSources = [];
  const inputHashes = new Map(), emittedHashes = new Map(), identities = new Map();
  const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
  let loadingOwners = true;
  const metadataFiles = new Set(["package.json", "tsconfig.json", "tsconfig.build.json", "integration-boundaries.json"]);
  if (optional) metadataFiles.add("tsconfig.optional.json");
  const ownerFiles = new Set();
  const toolRoots = Object.values(tools).map(path => resolve(path));
  const peerMetadata = new Set();
  const directoryIndexes = new Map();
  const indexLimits = { directories: 256, names: 32768, characters: 1048576 };
  let indexedNames = 0, indexedCharacters = 0;
  const discardIndex = directory => {
    const cached = directoryIndexes.get(directory);
    if (!cached) return;
    directoryIndexes.delete(directory);
    indexedNames -= cached.count;
    indexedCharacters -= cached.characters;
  };
  const directoryName = (directory, stat, component) => {
    let identity = [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs];
    const foldedComponent = component.toLowerCase();
    const cached = directoryIndexes.get(directory);
    if (cached && identity.every((value, index) => value === cached.identity[index]) && (!cached.partial || cached.names.has(foldedComponent))) {
      directoryIndexes.delete(directory);
      directoryIndexes.set(directory, cached);
      return cached.names.get(foldedComponent);
    }
    discardIndex(directory);
    const outside = directory !== root && (directory === sep || below(directory, root)) && !toolRoots.some(toolRoot => below(toolRoot, directory));
    let entries;
    const uncachedName = () => {
      const aliases = entries.filter(name => name.toLowerCase() === foldedComponent);
      return aliases.length > 1 ? null : aliases[0];
    };
    for (let attempt = 0; ; attempt += 1) {
      entries = fileSystem.readdirSync(directory);
      const after = fileSystem.lstatSync(directory);
      assert.ok(after.isDirectory() && !after.isSymbolicLink(), "compiler ancestor must be a nonlink directory: " + directory);
      if (!outside) { sameIdentity(stat, after); break; }
      for (const key of ["dev", "ino", "mode"]) assert.equal(after[key], stat[key], "compiler input identity changed: " + key);
      const afterIdentity = [after.dev, after.ino, after.mode, after.nlink, after.size, after.mtimeMs, after.ctimeMs];
      if (identity.every((value, index) => value === afterIdentity[index])) break;
      if (attempt === 2) return uncachedName();
      stat = after;
      identity = afterIdentity;
    }
    const complete = identity.every((value, index) => index < 5 ? Number.isSafeInteger(value) : Number.isFinite(value));
    if (!complete) return uncachedName();
    let characters = directory.length;
    for (const name of entries) {
      characters += name.length + name.toLowerCase().length;
      if (characters > indexLimits.characters) break;
    }
    const partial = entries.length > indexLimits.names || characters > indexLimits.characters;
    const names = new Map();
    if (partial) {
      // Large ancestors retain only queried names; every new query still scans
      // the complete listing, and every reuse requires a fresh matching identity.
      if (cached?.partial && identity.every((value, index) => value === cached.identity[index])) {
        for (const [key, value] of cached.names) names.set(key, value);
      }
      const name = uncachedName();
      names.set(foldedComponent, name);
      characters = directory.length;
      for (const [key, value] of names) characters += key.length + (value?.length ?? 0);
      if (names.size > indexLimits.names || characters > indexLimits.characters) {
        names.clear();
        names.set(foldedComponent, name);
        characters = directory.length + foldedComponent.length + (name?.length ?? 0);
      }
    } else {
      for (const name of entries) {
        const folded = name.toLowerCase();
        names.set(folded, names.has(folded) ? null : name);
      }
    }
    if (characters > indexLimits.characters) return uncachedName();
    const count = partial ? names.size : entries.length;
    while (directoryIndexes.size >= indexLimits.directories || indexedNames + count > indexLimits.names || indexedCharacters + characters > indexLimits.characters) {
      discardIndex(directoryIndexes.keys().next().value);
    }
    directoryIndexes.set(directory, { identity, names, count, characters, partial });
    indexedNames += count;
    indexedCharacters += characters;
    return names.get(foldedComponent);
  };
  const held = path => {
    const absolute = resolve(root, path);
    if (below(root.toLowerCase(), absolute.toLowerCase())) {
      assert.equal(absolute.slice(0, root.length), root, "case alias of package root");
      const local = relative(root, absolute).split(sep).join("/");
      if (local) {
        assertLiteralInputPath(local);
        return boundaries ? isHeldInputPath(local, boundaries) : false;
      }
    }
    return false;
  };
  const scope = path => {
    const absolute = resolve(root, path);
    assert.ok(!held(absolute), "held compiler input: " + absolute);
    const local = relative(root, absolute).split(sep).join("/");
    if (local === "src" || local.startsWith("src/")) return "source";
    if (optional && emittedHashes.has(absolute)) return "output";
    if (metadataFiles.has(local) || (loadingOwners && ownerFiles.has(local))) return "metadata";
    if (peerMetadata.has(absolute)) return "metadata";
    if (toolRoots.some(directory => below(directory, absolute))) return "tool";
    const admitted = [join(root, "src"), ...toolRoots, ...peerMetadata, ...[...metadataFiles, ...ownerFiles].map(path => join(root, path))];
    if (admitted.some(path => below(absolute, path))) return "ancestor";
    return undefined;
  };
  const physical = path => {
    const absolute = resolve(root, path);
    let current = isAbsolute(absolute) ? sep : root;
    let stat = fileSystem.lstatSync(current);
    for (const component of absolute.split(sep).filter(Boolean)) {
      assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), "compiler ancestor must be a nonlink directory: " + current);
      const name = directoryName(current, stat, component);
      if (name === undefined) return undefined;
      assert.ok(name === component, "noncanonical compiler path spelling: " + absolute);
      current = join(current, component);
      stat = fileSystem.lstatSync(current);
      assert.ok(!stat.isSymbolicLink(), "compiler path must not be a symlink: " + current);
    }
    assert.ok(stat.isDirectory() || (stat.isFile() && stat.nlink === 1), "compiler input must be regular and single-link: " + absolute);
    return stat;
  };
  const metadata = path => { checkCancellation(); return scope(path) ? physical(path) : undefined; };
  const sameIdentity = (before, after, filename) => {
    for (const key of ["dev", "ino", "mode", "nlink", "size", "mtimeMs", "ctimeMs"]) assert.equal(after[key], before[key], "compiler input identity changed: " + key + ": " + filename);
  };
  const read = (path, maximum = Infinity) => {
    checkCancellation();
    const absolute = resolve(root, path);
    const kind = scope(absolute);
    if (!kind || kind === "ancestor") return undefined;
    if (kind === "source") {
      assert.ok(sourceNames?.has(absolute) || optionalSources.some(directory => below(directory, absolute)), "compiler source is outside admitted root names: " + absolute);
    }
    if (kind === "tool" && !(absolute.endsWith(".d.ts") || absolute.endsWith(".d.mts") || absolute.endsWith(".d.cts") || absolute.endsWith("/package.json"))) return undefined;
    const before = physical(absolute);
    if (!before) return undefined;
    assert.ok(before.isFile() && before.size <= maximum, "compiler input must be a bounded regular file: " + absolute);
    checkCancellation();
    const descriptor = fileSystem.openSync(absolute, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let failed = false, failure, bytes;
    try {
      checkCancellation();
      sameIdentity(before, fileSystem.fstatSync(descriptor), absolute);
      checkCancellation();
      bytes = fileSystem.readFileSync(descriptor);
      assert.equal(bytes.length, before.size, "compiler input size changed: " + absolute);
      sameIdentity(before, fileSystem.fstatSync(descriptor), absolute);
      sameIdentity(before, physical(absolute), absolute);
      checkCancellation();
    } catch (error) { failed = true; failure = error; }
    try { fileSystem.closeSync(descriptor); } catch (error) {
      if (failed) throw new AggregateError([failure, error], "compiler read and close failed");
      throw error;
    }
    if (failed) throw failure;
    checkCancellation();
    if (optional) {
      const hashes = kind === "output" ? emittedHashes : inputHashes;
      const digest = sha256(bytes);
      if (hashes.has(absolute)) assert.equal(hashes.get(absolute), digest, "compiler " + (kind === "output" ? "output" : "input") + " bytes changed: " + absolute);
      if (identities.has(absolute)) sameIdentity(identities.get(absolute), before, absolute);
      hashes.set(absolute, digest);
      identities.set(absolute, before);
    }
    return bytes;
  };
  const entries = path => {
    const files = [], directories = [];
    if (!metadata(path)?.isDirectory()) return { files, directories };
    for (const name of fileSystem.readdirSync(path).sort()) {
      const child = join(path, name);
      if (held(child)) continue;
      const stat = metadata(child);
      if (stat?.isDirectory()) directories.push(name);
      else if (stat?.isFile()) files.push(name);
    }
    return { files, directories };
  };
  const host = {
    useCaseSensitiveFileNames: true,
    getCurrentDirectory: () => root,
    readFile: path => read(path)?.toString("utf8"),
    fileExists: path => metadata(path)?.isFile() ?? false,
    directoryExists: path => metadata(path)?.isDirectory() ?? false,
    getDirectories: path => entries(path).directories.map(name => join(path, name)),
    readDirectory: (path, extensions, excludes, includes, depth) => ts.matchFiles(resolve(root, path), extensions, excludes, includes, true, root, depth, entries, path => {
      assert.ok(metadata(path), "unadmitted compiler realpath: " + path);
      return resolve(root, path);
    }),
    realpath: path => {
      assert.ok(metadata(path), "unadmitted compiler realpath: " + path);
      return resolve(root, path);
    },
  };
  boundaries = validateBoundaries(JSON.parse(read(join(root, "integration-boundaries.json"), 300000)));
  for (const entry of boundaries.fixtureDirectories) ownerFiles.add(entry.owner);
  loadBoundaries(root, { readAdmittedInput: read });
  loadingOwners = false;
  ownerFiles.clear();
  return {
    host,
    bindings() {
      checkCancellation();
      for (const [path, before] of identities) sameIdentity(before, physical(path), path);
      return { inputHashes: Object.fromEntries(inputHashes), emittedHashes: Object.fromEntries(emittedHashes) };
    },
    admitPeer() {
      const manifest = JSON.parse(read(join(root, "package.json")));
      if (optional && tools.yaml) {
        assert.equal(manifest.peerDependenciesMeta?.yaml?.optional, true, "YAML declarations require the explicit optional peer");
        assert.ok(typeof manifest.peerDependencies?.yaml === "string", "YAML peer version must be declared");
        const yaml = JSON.parse(read(join(tools.yaml, "package.json")));
        assert.equal(yaml.name, "yaml", "YAML declaration package identity");
        assert.equal(yaml.version, manifest.peerDependencies.yaml, "YAML declaration version must match the fixed peer");
      }
      let peerPaths;
      if (manifest.devDependencies?.["safe-bash-contracts"]?.startsWith("npm:")) {
        const admittedPackages = new Set();
        const selected = Object.fromEntries(Object.entries({ ...manifest.devDependencies, ...manifest.dependencies }).map(([name, spec]) => [name, publishedSpec(spec)]));
        const admit = (name, spec, importer) => {
          assertLiteralInputPath(name);
          spec = publishedSpec(spec);
          const pin = selected[name];
          if (spec.startsWith("npm:@poe-platform/") && pin?.startsWith("npm:@poe-platform/")) {
            assert.equal(spec.slice(0, spec.lastIndexOf("@")), pin.slice(0, pin.lastIndexOf("@")), "selected dependency identity");
            assert.ok(semver.lte(spec.slice(spec.lastIndexOf("@") + 1), pin.slice(pin.lastIndexOf("@") + 1)), "selected dependency must not downgrade a child");
            spec = pin;
            importer = root;
          }
          const publicFilesystem = name === "@poe-code/safe-fs" && selected["@poe-platform/safe-fs"];
          if (publicFilesystem) assert.equal(spec, publicFilesystem.startsWith("npm:") ? publicFilesystem : "npm:@poe-platform/safe-fs@" + publicFilesystem, "filesystem aliases must share the selected public pin");
          let location = importer, dependencyRoot;
          for (;;) {
            const candidate = join(location, "node_modules", publicFilesystem ? "@poe-platform/safe-fs" : name);
            const metadataPath = join(candidate, "package.json");
            peerMetadata.add(metadataPath);
            if (metadata(metadataPath)?.isFile()) { dependencyRoot = candidate; break; }
            peerMetadata.delete(metadataPath);
            if (dirname(location) === location) break;
            location = dirname(location);
          }
          assert.ok(dependencyRoot, "Missing published declaration dependency: " + name);
          const dependency = JSON.parse(read(join(dependencyRoot, "package.json"), 256 * 1024));
          const aliased = spec.startsWith("npm:");
          if (aliased) {
            const at = spec.lastIndexOf("@");
            const version = spec.slice(at + 1);
            assert.ok(version.split(".").length === 3 && [...version].every(character => "0123456789.".includes(character)), "Published dependencies require exact versions");
            assert.equal(dependency.name, spec.slice(4, at), "published dependency identity");
            assert.equal(dependency.version, version, "published dependency version");
          } else assert.equal(dependency.name, name, "declaration dependency identity");
          if (aliased) {
            for (const [route, target] of Object.entries(dependency.exports ?? {})) {
              const types = selectConditionalTarget(target?.types, new Set(["node", "import", "default"]));
              if (types == null) continue;
              assert.ok(typeof types === "string" && types.startsWith("./dist/") && types.endsWith(".d.ts"), "published declarations must remain below dist");
              if (types.includes("*")) {
                assert.equal(types.split("*").length, 2, "published declaration target must have one pattern");
                assert.equal(route.split("*").length, 2, "published declaration pattern must match an export pattern");
              }
              assertLiteralInputPath(types.slice(2).replace("*", "entry"));
              if (pin) {
                assert.ok(route === "." || route.startsWith("./"), "published export route must be relative");
                if (route !== ".") assertLiteralInputPath(route.slice(2).replace("*", "entry"));
                peerPaths ??= {};
                peerPaths[name + (route === "." ? "" : route.slice(1))] = [join(dependencyRoot, types)];
              }
            }
          }
          if (admittedPackages.has(dependencyRoot)) return;
          admittedPackages.add(dependencyRoot);
          toolRoots.push(dependencyRoot);
          for (const [child, version] of Object.entries(dependency.dependencies ?? {})) admit(child, version, dependencyRoot);
        };
        for (const [name, spec] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) admit(name, spec, root);
        return peerPaths;
      }
      // Explicit private workspace profiles admit declarations only, never sibling source.
      for (const [name, profile] of Object.entries(manifest.poeCode?.integration?.privateWorkspaces ?? {})) {
        assert.ok(name === "@poe-code/pdf-ast" || name === "@poe-code/audio-ast" || name === "@poe-code/ts-ast" || name === "safe-bash-contracts" || name.startsWith("safe-bash-command-") || name.startsWith("safe-bash-") && name.endsWith("-engine"), "private workspace must own admitted contracts, an engine or a command");
        const directory = ["@poe-code/pdf-ast", "@poe-code/audio-ast", "@poe-code/ts-ast"].includes(name) ? name.slice("@poe-code/".length) : name;
        assertLiteralInputPath(directory);
        assert.ok(!directory.includes("/"), "private workspace name must be a literal directory");
        assert.equal(manifest.devDependencies?.[name], "*", "private workspace must be an explicit local build dependency");
        const implementationRoot = resolve(root, "../" + directory);
        peerMetadata.add(join(implementationRoot, "package.json"));
        const implementation = JSON.parse(read(join(implementationRoot, "package.json"), 65536));
        assert.equal(implementation.name, name, "private workspace identity");
        assert.equal(implementation.private, true, "command implementation must remain private");
        assert.equal(implementation.version, profile.version, "private workspace version");
        assert.equal(implementation.type, "module", "private workspace must use ESM");
        assert.deepEqual(implementation.dependencies ?? {}, profile.dependencies, "private workspace runtime closure");
        assert.deepEqual(implementation.devDependencies ?? {}, profile.devDependencies, "private workspace build closure");
        assert.deepEqual(implementation.peerDependencies ?? {}, profile.peerDependencies ?? {}, "private workspace peer closure");
        assert.deepEqual(implementation.peerDependenciesMeta ?? {}, profile.peerDependenciesMeta ?? {}, "private workspace peer metadata");
        for (const [peer, range] of Object.entries(implementation.peerDependencies ?? {})) {
          assert.equal(implementation.peerDependenciesMeta?.[peer]?.optional, true, "private workspace peers must be optional");
          assert.equal(manifest.peerDependencies?.[peer], range, "private workspace peer must match parent admission");
          assert.equal(manifest.peerDependenciesMeta?.[peer]?.optional, true, "private workspace peer requires parent optional admission");
        }
        assert.ok(!Object.keys(implementation.optionalDependencies ?? {}).length, "private workspace has no implicit optional dependency closure");
        const routes = Object.entries(implementation.exports ?? {});
        assert.ok(routes.length > 0 && routes.length <= 128, "private workspace has bounded explicit exports");
        for (const [route, target] of routes) {
          assert.ok(route === "." || route.startsWith("./"), "private export route must be relative");
          if (route !== ".") assertLiteralInputPath(route.slice(2));
          const environments = [new Set(["node", "import", "default"]), new Set(["workerd", "worker", "browser", "import", "default"])];
          for (const conditions of environments) {
            const runtime = selectConditionalTarget(target, conditions);
            if (runtime === null) continue;
            const types = selectConditionalTarget(target?.types, conditions);
            assert.ok(typeof types === "string" && types.startsWith("./dist/") && types.endsWith(".d.ts"), "private workspace declarations must remain below dist");
            assertLiteralInputPath(types.slice(2));
            assert.equal(runtime, types.slice(0, -5) + ".js", "private workspace runtime/declaration route pair");
            peerPaths ??= {};
            peerPaths[name + (route === "." ? "" : route.slice(1))] ??= [resolve(implementationRoot, types)];
          }
        }
        toolRoots.push(join(implementationRoot, "dist"));
      }
      if (manifest.devDependencies?.["safe-bash-media-engine"] !== undefined) {
        const packages = {
          "safe-bash-media-engine": { version: "0.0.2", dependencies: { saxes: "^6.0.0", "@poe-code/remote-execution": "npm:@poe-platform/remote-execution@0.0.2", "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.0", "@noble/hashes": "2.4.0" }, devDependencies: { "safe-bash-checksum-engine": "npm:@poe-platform/safe-bash-checksum-engine@" + manifest.poeCode.integration.privateWorkspaces["safe-bash-checksum-engine"].version, miniflare: "4.20260708.1" }, routes: { ".": "index" } },
          "@poe-code/remote-execution": { version: "0.0.2", dependencies: { "@poe-code/safe-fs": "npm:@poe-platform/safe-fs@1.0.1" }, routes: { ".": "index", "./protocol": "protocol", "./binary": "binary", "./wire": "wire.generated" } },
        };
        peerPaths ??= {};
        for (const [name, profile] of Object.entries(packages)) {
          const directory = name.split("/").at(-1);
          assert.equal(manifest.devDependencies[name], "*", "media declarations require explicit local build dependencies");
          const implementationRoot = resolve(root, "../" + directory);
          const metadata = join(implementationRoot, "package.json");
          peerMetadata.add(metadata);
          const implementation = JSON.parse(read(metadata, 65536));
          assert.equal(implementation.name, name, "media declaration workspace identity");
          assert.equal(implementation.private, true, "media implementation must remain private");
          assert.equal(implementation.version, profile.version, "media declaration workspace version");
          assert.equal(implementation.type, "module", "media declaration workspace uses ESM");
          assert.deepEqual(implementation.dependencies, profile.dependencies, "media declaration runtime closure");
          assert.deepEqual(implementation.devDependencies ?? {}, profile.devDependencies ?? {}, "media declaration build closure");
          assert.ok(!Object.keys(implementation.peerDependencies ?? {}).length && !Object.keys(implementation.optionalDependencies ?? {}).length, "media declarations have no implicit dependency closure");
          for (const [route, file] of Object.entries(profile.routes)) {
            assert.deepEqual(implementation.exports?.[route], {
              types: "./dist/" + file + ".d.ts", workerd: "./dist/" + file + ".js",
              browser: "./dist/" + file + ".js", node: "./dist/" + file + ".js", default: "./dist/" + file + ".js",
            }, "media portable declaration/runtime condition routes");
            peerPaths[name + (route === "." ? "" : route.slice(1))] = [join(implementationRoot, "dist/" + file + ".d.ts")];
          }
          toolRoots.push(join(implementationRoot, "dist"));
        }
        const filesystemRoot = resolve(root, "../safe-fs");
        const filesystemMetadata = join(filesystemRoot, "package.json");
        peerMetadata.add(filesystemMetadata);
        const filesystem = JSON.parse(read(filesystemMetadata, 65536));
        assert.equal(filesystem.name, "@poe-code/safe-fs", "canonical media filesystem declaration identity");
        assert.equal(filesystem.exports?.["./contracts"]?.types, "./dist/contracts/index.d.ts", "canonical media filesystem contracts entry");
        toolRoots.push(join(filesystemRoot, "dist"));
        peerPaths["@poe-code/safe-fs/contracts"] = [join(filesystemRoot, "dist/contracts/index.d.ts")];
        for (const file of ["object", "errors"]) {
          assert.equal(filesystem.exports?.["./contracts/" + file]?.types, "./dist/contracts/" + file + ".d.ts", "canonical media filesystem contract subpath");
          peerPaths["@poe-code/safe-fs/contracts/" + file] = [join(filesystemRoot, "dist/contracts/" + file + ".d.ts")];
        }
      }
      if (manifest.devDependencies?.["@poe-code/safe-fs"] !== undefined) {
        assert.equal(manifest.devDependencies["@poe-code/safe-fs"], "*", "SafeFS build dependency must be the local workspace");
        const filesystemRoot = resolve(root, "../safe-fs");
        const metadataPath = join(filesystemRoot, "package.json");
        peerMetadata.add(metadataPath);
        const filesystem = JSON.parse(read(metadataPath, 65536));
        const runtimeCore = filesystem.exports?.["./runtime-core"];
        if (runtimeCore !== undefined) {
          assert.equal(filesystem.name, "@poe-code/safe-fs", "canonical SafeFS workspace identity");
          assert.deepEqual(runtimeCore, { types: "./dist/runtime-core.d.ts", import: "./dist/runtime-core.js" }, "canonical SafeFS runtime-core routes");
          toolRoots.push(join(filesystemRoot, "dist"));
          peerPaths = { ...peerPaths, "@poe-code/safe-fs/runtime-core": [join(filesystemRoot, "dist/runtime-core.d.ts")], "@poe-code/safe-fs/fs/memory": [join(filesystemRoot, "dist/fs/memory/index.d.ts")] };
        }
      }
      if (manifest.peerDependencies?.["poe-code"]) {
        const checkout = manifest.poeCode?.integration?.peerProfile === "checkout-root";
        if (checkout) assert.equal(manifest.devDependencies?.["poe-code"], "file:../..", "checkout peer must use the explicit local root");
        const peerRoot = checkout ? resolve(root, "../..") : join(root, "node_modules/poe-code");
        peerMetadata.add(join(peerRoot, "package.json"));
        const peer = JSON.parse(read(join(peerRoot, "package.json")));
        assert.equal(peer.name, "poe-code", "canonical public peer identity");
        const detached = checkout && peer.exports?.["./safe-fs"] === undefined;
        const compileDeclaration = (target, workspaceTarget, message) => {
          const parts = workspaceTarget.split("/");
          const publicTarget = [".", "dist", "types", parts[2], ...parts.slice(4)].join("/");
          assert.ok(target === workspaceTarget || checkout && target === publicTarget, message);
          // Root publication follows workspace compilation; its mirror need not exist yet.
          return checkout ? workspaceTarget : target;
        };
        const exported = detached
          ? { types: "./packages/safe-fs/dist/index.d.ts" }
          : peer.exports?.["./safe-fs"];
        const target = compileDeclaration(typeof exported?.types === "string" ? exported.types : exported?.types?.default,
          "./packages/safe-fs/dist/index.d.ts", "canonical public SafeFS declaration entry");
        if (checkout && !detached) assert.equal(exported.import, "./dist/shared/safe-js/safe-fs.js", "canonical public SafeFS must use the shared SafeJS runtime");
        toolRoots.push(join(peerRoot, "packages/safe-fs/dist"));
        peerPaths = { ...peerPaths, "poe-code/safe-fs": [resolve(peerRoot, target)] };
        const core = detached
          ? { types: "./packages/safe-fs/dist/core.d.ts" }
          : peer.exports?.["./safe-fs/core"];
        if (core !== undefined) {
          const coreTarget = compileDeclaration(typeof core.types === "string" ? core.types : core.types?.default,
            "./packages/safe-fs/dist/core.d.ts", "canonical public SafeFS core declaration entry");
          if (checkout && !detached) assert.equal(core.import, "./dist/shared/safe-js/safe-fs-core.js", "canonical public SafeFS core must use the shared SafeJS runtime");
          peerPaths["poe-code/safe-fs/core"] = [resolve(peerRoot, coreTarget)];
        }
        if (manifest.devDependencies?.["@poe-code/safe-js"] !== undefined) {
          assert.equal(manifest.devDependencies["@poe-code/safe-js"], "*", "SafeJS build dependency must be the local workspace");
          const exported = detached ? { types: "./packages/safe-js/dist/core.d.ts" } : peer.exports?.["./safe-js/core"];
          const target = compileDeclaration(typeof exported?.types === "string" ? exported.types : exported?.types?.default,
            "./packages/safe-js/dist/core.d.ts", "canonical public SafeJS declaration entry");
          peerPaths["poe-code/safe-js/core"] = [resolve(peerRoot, target)];
          toolRoots.push(join(peerRoot, "packages/safe-js/dist"));
        }
        if (manifest.devDependencies?.['@poe-code/safe-playwright'] !== undefined) {
          assert.equal(manifest.devDependencies['@poe-code/safe-playwright'], '*', 'Playwright build dependency must be the local workspace');
          for (const entry of ['index', 'adapter']) {
            const name = entry === 'index' ? './safe-playwright' : './safe-playwright/adapter';
            const exported = detached
              ? { types: './packages/safe-playwright/dist/' + entry + '.d.ts', import: './packages/safe-playwright/dist/' + entry + '.js' }
              : peer.exports?.[name];
            const target = compileDeclaration(exported?.types, `./packages/safe-playwright/dist/${entry}.d.ts`, 'canonical public Playwright declaration entry');
            assert.equal(exported?.import, `./packages/safe-playwright/dist/${entry}.js`, 'canonical public Playwright runtime entry');
            peerPaths['poe-code/' + name.slice(2)] = [resolve(peerRoot, target)];
          }
          toolRoots.push(join(peerRoot, 'packages/safe-playwright/dist'));
        }
        if (manifest.devDependencies?.["safe-bash-command-ssconvert"] !== undefined) {
          assert.equal(manifest.devDependencies["safe-bash-command-ssconvert"], "*", "ssconvert SDK build dependency must be the local workspace");
          const exported = peer.exports?.["./ssconvert"];
          const target = compileDeclaration(exported?.types, "./packages/safe-bash-command-ssconvert/dist/index.d.ts", "canonical public ssconvert declaration entry");
          assert.ok(["./dist/ssconvert/index.js", target.slice(0, -5) + ".js"].includes(exported?.import), "canonical public ssconvert runtime entry");
          peerPaths["poe-code/ssconvert"] = [resolve(peerRoot, target)];
          peerPaths["safe-bash-command-ssconvert"] = [resolve(peerRoot, target)];
          toolRoots.push(join(peerRoot, "packages/safe-bash-command-ssconvert/dist"));
        }
        if (manifest.devDependencies?.["safe-bash-command-csvkit"] !== undefined) {
          assert.equal(manifest.devDependencies["safe-bash-command-csvkit"], "*", "CSV SDK build dependency must be the local workspace");
          const exported = peer.exports?.["./csvkit"];
          const target = compileDeclaration(exported?.types, "./packages/safe-bash-command-csvkit/dist/index.d.ts", "canonical public CSV declaration entry");
          assert.ok(["./dist/csvkit/index.js", target.slice(0, -5) + ".js"].includes(exported?.import), "canonical public CSV runtime entry");
          peerPaths["poe-code/csvkit"] = [resolve(peerRoot, target)];
          peerPaths["safe-bash-command-csvkit"] = [resolve(peerRoot, target)];
          toolRoots.push(join(peerRoot, "packages/safe-bash-command-csvkit/dist"));
        }
      }
      const portableDependencies = Object.keys(manifest.dependencies ?? {}).length
        ? manifest.dependencies
        : Object.fromEntries(Object.entries(manifest.devDependencies ?? {}).filter(([name]) => ["@noble/hashes", "@noble/ciphers", "@poe-code/office-package"].includes(name)));
      if (Object.keys(portableDependencies).length) {
        const dependencies = { "@noble/hashes": "2.4.0", "@noble/ciphers": "2.4.0" };
        const sharedArchive = Object.hasOwn(portableDependencies, "@poe-code/office-package");
        assert.deepEqual(portableDependencies, { ...dependencies, ...(sharedArchive ? { "@poe-code/office-package": "*" } : {}) }, "portable dependency contract");
        const dependencyBase = manifest.poeCode?.integration?.peerProfile === "checkout-root" ? resolve(root, "../..") : root;
        peerPaths ??= {};
        for (const [name, version] of Object.entries(dependencies)) {
          const dependencyRoot = join(dependencyBase, "node_modules", name);
          const metadataPath = join(dependencyRoot, "package.json");
          peerMetadata.add(metadataPath);
          const dependency = JSON.parse(read(metadataPath, 64 * 1024));
          assert.equal(dependency.name, name, "portable dependency identity");
          assert.equal(dependency.version, version, "portable dependency identity");
          assert.deepEqual(dependency.dependencies ?? {}, {}, "portable dependency must not introduce declaration dependencies");
          toolRoots.push(dependencyRoot);
          peerPaths[name + "/*"] = [join(dependencyRoot, "*")];
        }
        if (sharedArchive) {
          const checkout = manifest.poeCode?.integration?.peerProfile === "checkout-root";
          const dependencyRoot = checkout ? join(dependencyBase, "packages/office-package") : join(root, "node_modules/@poe-code/office-package");
          const metadataPath = join(dependencyRoot, "package.json");
          peerMetadata.add(metadataPath);
          const dependency = JSON.parse(read(metadataPath, 64 * 1024));
          assert.equal(dependency.name, "@poe-code/office-package", "shared archive dependency identity");
          assert.equal(dependency.version, "0.0.2", "shared archive dependency version");
          assert.deepEqual(dependency.dependencies, { "@poe-code/compression": "npm:@poe-platform/compression@0.0.1", "safe-bash-checksum-engine": "npm:@poe-platform/safe-bash-checksum-engine@" + manifest.poeCode.integration.privateWorkspaces["safe-bash-checksum-engine"].version }, "shared archive dependency closure");
          const exports = {
            ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
            "./zip": { types: "./dist/zip.d.ts", import: "./dist/zip.js" },
            "./compression": { types: "./dist/compression.d.ts", import: "./dist/compression.js" },
            "./zip-sync": { types: "./dist/zip-sync.d.ts", import: "./dist/zip-sync.js" },
          };
          assert.deepEqual(dependency.exports, exports, "shared archive declaration exports");
          const codecRoot = checkout ? join(dependencyBase, "packages/compression") : join(root, "node_modules/@poe-code/compression");
          const codecMetadataPath = join(codecRoot, "package.json");
          peerMetadata.add(codecMetadataPath);
          const codec = JSON.parse(read(codecMetadataPath, 64 * 1024));
          assert.equal(codec.name, "@poe-code/compression", "shared compression dependency identity");
          assert.equal(codec.version, "0.0.1", "shared compression dependency version");
          assert.equal(codec.private, true, "shared compression dependency must stay private");
          assert.deepEqual(codec.dependencies, { "safe-bash-byte-codec-engine": "*" }, "shared compression dependency closure");
          assert.deepEqual(codec.exports, { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } }, "shared compression declaration exports");
          toolRoots.push(join(codecRoot, "dist"));
          peerPaths["@poe-code/compression"] = [join(codecRoot, "dist/index.d.ts")];
          toolRoots.push(join(dependencyRoot, "dist"));
          for (const [name, entry] of Object.entries(exports)) {
            peerPaths["@poe-code/office-package" + (name === "." ? "" : name.slice(1))] = [resolve(dependencyRoot, entry.types)];
          }
        }
      }
      if (manifest.devDependencies?.["safe-bash-pdf-engine"] !== undefined) {
        assert.equal(manifest.private, true, "PDF SDK build dependency is internal only");
        assert.equal(manifest.devDependencies["safe-bash-pdf-engine"], "*", "PDF SDK build dependency must be the local workspace");
        const exports = { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } };
        const packageExports = {
          "safe-bash-pdf-engine": exports,
          "@poe-code/pdf-ast": { ...exports, "./image": { types: "./dist/image.d.ts", import: "./dist/image.js" } },
        };
        const packages = {
          "safe-bash-pdf-engine": { "pdf-lib": "1.17.1", "@pdf-lib/fontkit": "1.1.1" },
          "@poe-code/pdf-ast": {},
        };
        peerPaths ??= {};
        for (const [name, dependencies] of Object.entries(packages)) {
          const dependencyRoot = resolve(root, "../" + name.split("/").at(-1));
          const metadataPath = join(dependencyRoot, "package.json");
          peerMetadata.add(metadataPath);
          const dependency = JSON.parse(read(metadataPath, 64 * 1024));
          assert.equal(dependency.name, name, "PDF SDK dependency identity");
          assert.ok(typeof dependency.version === "string" && dependency.version.length > 0, "PDF SDK dependency version must be declared");
          assert.equal(dependency.version, manifest.poeCode?.integration?.privateWorkspaces?.[name]?.version, "PDF SDK dependency version");
          assert.equal(dependency.private, true, "PDF SDK implementation must remain private");
          assert.deepEqual(dependency.dependencies ?? {}, dependencies, "PDF SDK dependency closure");
          assert.deepEqual(dependency.exports, packageExports[name], "PDF SDK declaration exports");
          toolRoots.push(join(dependencyRoot, "dist"));
          for (const [subpath, entry] of Object.entries(packageExports[name])) {
            peerPaths[name + (subpath === "." ? "" : subpath.slice(1))] = [resolve(dependencyRoot, entry.types)];
          }
        }
      }
      if (manifest.devDependencies?.["safe-bash-command-op"] !== undefined) {
        assert.equal(manifest.private, true, "op build dependency is internal only");
        assert.equal(manifest.devDependencies["safe-bash-command-op"], "*", "op build dependency must be the local workspace");
        const opRoot = resolve(root, "../safe-bash-command-op");
        peerMetadata.add(join(opRoot, "package.json"));
        const op = JSON.parse(read(join(opRoot, "package.json")));
        assert.equal(op.name, "safe-bash-command-op", "internal op package identity");
        assert.equal(op.private, true, "op implementation must remain private");
        assert.equal(op.exports?.["."]?.types, "./dist/index.d.ts", "internal op declaration entry");
        toolRoots.push(join(opRoot, "dist"));
        peerPaths = { ...peerPaths, "safe-bash-command-op": [join(opRoot, "dist/index.d.ts")] };
      }
      if (peerPaths) {
        for (const [name, declarations] of Object.entries(peerPaths)) {
          if (name.startsWith("poe-code/safe-")) peerPaths["@poe-code/" + name.slice("poe-code/".length)] = declarations;
        }
      }
      return peerPaths;
    },
    admitSources(paths) {
      sourceNames = new Set(paths.map(path => resolve(root, path)));
      for (const path of sourceNames) {
        assert.equal(scope(path), "source", "build root must be admitted source");
        assert.ok(metadata(path)?.isFile(), "build root must be a regular source file");
      }
      if (optional) {
        const manifest = JSON.parse(read(join(root, "package.json")));
        for (const entry of manifest.files ?? []) {
          if (!entry.startsWith("!")) continue;
          const path = entry.slice(1);
          assertLiteralInputPath(path);
          assert.ok(path.startsWith("dist/"), "optional ownership must be declared below dist");
          if (path.endsWith(".map")) continue;
          const source = "src/" + path.slice(5);
          optionalSources.push(join(root, source.endsWith(".d.ts") ? source.slice(0, -5) + ".ts" : source.endsWith(".js") ? source.slice(0, -3) + ".ts" : source));
        }
      }
    },
    writeFile(path, data, writeByteOrderMark) {
      checkCancellation();
      const absolute = resolve(root, path);
      const output = join(root, "dist");
      assert.ok(absolute !== output && below(output, absolute), "compiler output must remain below dist");
      let directory = root;
      for (const component of relative(root, dirname(absolute)).split(sep)) {
        directory = join(directory, component);
        if (!physical(directory)) fileSystem.mkdirSync(directory);
        assert.ok(physical(directory)?.isDirectory(), "compiler output ancestor must be a directory");
      }
      const before = physical(absolute);
      assert.ok(!before || before.isFile(), "compiler output must be a regular file");
      checkCancellation();
      // Never open an existing output for writing: on macOS the open itself can
      // change ctime. Prepare a new single-link file, then revalidate both names
      // before replacing the admitted destination.
      const temporary = join(dirname(absolute), ".emit-" + randomUUID());
      const descriptor = fileSystem.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, before ? before.mode & 0o777 : 0o666);
      let failed = false, failure, temporaryIdentity, published = false;
      try {
        discardIndex(dirname(absolute));
        checkCancellation();
        const opened = fileSystem.fstatSync(descriptor);
        assert.ok(opened.isFile() && opened.nlink === 1, "compiler output must be regular and single-link");
        sameIdentity(opened, physical(temporary));
        checkCancellation();
        fileSystem.writeFileSync(descriptor, (writeByteOrderMark ? "\uFEFF" : "") + data, "utf8");
        checkCancellation();
      } catch (error) { failed = true; failure = error; }
      try { temporaryIdentity = fileSystem.fstatSync(descriptor); } catch (error) {
        failure = failed ? new AggregateError([failure, error], "compiler write and stat failed") : error;
        failed = true;
      }
      try { fileSystem.closeSync(descriptor); } catch (error) {
        failure = failed ? new AggregateError([failure, error], "compiler write and close failed") : error;
        failed = true;
      }
      if (!failed) try {
        checkCancellation();
        assert.ok(temporaryIdentity.isFile() && temporaryIdentity.nlink === 1, "compiler output must be regular and single-link");
        sameIdentity(temporaryIdentity, physical(temporary));
        const current = physical(absolute);
        if (before) sameIdentity(before, current);
        else assert.equal(current, undefined, "compiler output appeared before publication");
        checkCancellation();
        fileSystem.renameSync(temporary, absolute);
        published = true;
        discardIndex(dirname(absolute));
      } catch (error) { failed = true; failure = error; }
      if (!published) try {
        discardIndex(dirname(absolute));
        const current = physical(temporary);
        if (current) {
          assert.ok(temporaryIdentity, "compiler temporary output identity is unavailable");
          sameIdentity(temporaryIdentity, current);
          fileSystem.unlinkSync(temporary);
          discardIndex(dirname(absolute));
        }
      } catch (error) {
        failure = failed ? new AggregateError([failure, error], "compiler write and temporary cleanup failed") : error;
        failed = true;
      }
      if (failed) throw failure;
      checkCancellation();
      if (optional) {
        emittedHashes.set(absolute, sha256(Buffer.from((writeByteOrderMark ? "\uFEFF" : "") + data, "utf8")));
        assert.ok(read(absolute), "compiler output disappeared before byte verification: " + absolute);
      }
    },
  };
}

export async function buildPackage({ root = packageRoot, args = [], profile = "default", signal, fileSystem = fs, tools, write = text => process.stdout.write(text) } = {}) {
  assert.ok(profile === "default" || profile === "optional", "unknown guarded compiler profile");
  const flags = args.filter(argument => argument === "--optional").length;
  assert.ok(flags <= 1 && !(flags && profile === "optional"), "duplicate optional compiler profile");
  const optional = profile === "optional" || flags === 1;
  const checkCancellation = () => { if (signal?.aborted) throw signal.reason; };
  checkCancellation();
  tools ??= declarationTools(optional);
  root = resolve(root);
  await assertSafeOutputDirectory(root, join(root, "dist"), {
    lstat: async path => fileSystem.lstatSync(path),
    realpath: async path => fileSystem.realpathSync(path),
  });
  checkCancellation();
  assert.ok(args.every(argument => !argument.startsWith("@")), "compiler response files are not an admitted build route");
  const command = ts.parseCommandLine(args.filter(argument => argument !== "--optional"));
  for (const option of ts.optionDeclarations) {
    const value = command.options[option.name];
    if (option.isFilePath && typeof value === "string") command.options[option.name] = resolve(root, value);
    if (option.element?.isFilePath && Array.isArray(value)) command.options[option.name] = value.map(path => resolve(root, path));
  }
  assert.equal(command.fileNames.length, 0, "build source roots come only from the admitted config");
  const configName = optional ? "tsconfig.optional.json" : "tsconfig.build.json";
  assert.ok(!command.options.project || resolve(root, command.options.project) === join(root, configName), "build project must remain " + configName);
  if (optional) assert.ok(Object.keys(command.options).every(option => ["project", "pretty", "listFiles", "listEmittedFiles"].includes(option)), "optional profile does not permit compiler option overrides");
  for (const option of ["watch", "build", "incremental", "composite", "showConfig", "listFilesOnly", "generateTrace", "generateCpuProfile", "help", "all", "init", "version", "diagnostics", "extendedDiagnostics", "locale"]) assert.ok(!command.options[option], "unsupported guarded build mode: " + option);
  const inputs = compilerInputs(root, tools, fileSystem, optional, checkCancellation);
  const configuration = ts.readConfigFile(join(root, configName), inputs.host.readFile);
  const parsed = ts.parseJsonConfigFileContent(configuration.config ?? {}, inputs.host, root, command.options, join(root, configName));
  assert.ok(!parsed.projectReferences?.length, "project references are not supported by the guarded one-shot build");
  assert.equal(parsed.options.rootDir, join(root, "src"), "build rootDir must remain src");
  assert.equal(parsed.options.outDir, join(root, "dist"), "build outDir must remain dist");
  assert.ok(!parsed.options.declarationDir || below(join(root, "dist"), parsed.options.declarationDir), "build declarationDir must remain below dist");
  assert.ok(!parsed.options.outFile && !parsed.options.incremental && !parsed.options.composite, "build must emit individual nonincremental dist files");
  if (optional) {
    assert.deepEqual(parsed.fileNames, [join(root, "src/optional.ts")], "optional profile must retain the single declared optional root");
    assert.ok(parsed.options.declaration && !parsed.options.noEmit && !parsed.options.emitDeclarationOnly, "optional profile must emit runtime and declarations");
    assert.ok(!parsed.options.declarationDir || parsed.options.declarationDir === join(root, "dist"), "optional declarations must remain in dist");
  }
  const errors = [...command.errors, ...(configuration.error ? [configuration.error] : []), ...parsed.errors];
  let admitted = parsed.fileNames;
  if (optional) {
    const baseConfig = ts.readConfigFile(join(root, "tsconfig.build.json"), inputs.host.readFile);
    const base = ts.parseJsonConfigFileContent(baseConfig.config ?? {}, inputs.host, root, undefined, join(root, "tsconfig.build.json"));
    assert.ok(!base.projectReferences?.length, "project references are not supported by the guarded one-shot build");
    errors.push(...(baseConfig.error ? [baseConfig.error] : []), ...base.errors);
    admitted = [...new Set([...base.fileNames, ...parsed.fileNames])];
  }
  const formatHost = { getCanonicalFileName: path => path, getCurrentDirectory: () => root, getNewLine: () => "\n" };
  const report = diagnostics => write((parsed.options.pretty ? ts.formatDiagnosticsWithColorAndContext : ts.formatDiagnostics)(diagnostics, formatHost));
  if (errors.length) { report(errors); return { status: 1, rootNames: parsed.fileNames, emittedFiles: [], ...(optional ? inputs.bindings() : {}) }; }
  const peerPaths = inputs.admitPeer();
  if (peerPaths) parsed.options.paths = { ...parsed.options.paths, ...peerPaths };
  inputs.admitSources(admitted);
  const emittedFiles = [];
  let emissionFailed = false, emissionFailure;
  const host = {
    ...ts.createCompilerHost(parsed.options),
    ...inputs.host,
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: path => path,
    getDefaultLibFileName: options => join(tools.typescriptLib, ts.getDefaultLibFileName(options)),
    getDefaultLibLocation: () => tools.typescriptLib,
    getSourceFile(path, languageVersion) {
      const text = inputs.host.readFile(path);
      return text === undefined ? undefined : ts.createSourceFile(path, text, languageVersion, true);
    },
    trace: text => write(text + "\n"),
    writeFile(path, data, writeByteOrderMark) {
      if (emissionFailed) throw emissionFailure;
      try {
        inputs.writeFile(path, data, writeByteOrderMark);
        emittedFiles.push(path);
      } catch (error) {
        if (optional) { emissionFailed = true; emissionFailure = error; }
        throw error;
      }
    },
  };
  const program = ts.createProgram(parsed.fileNames, parsed.options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  checkCancellation();
  if (optional) {
    inputs.bindings();
    if (diagnostics.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)) {
      report(diagnostics);
      return { status: 1, rootNames: parsed.fileNames, emittedFiles: [], ...inputs.bindings() };
    }
  }
  const opEntry = peerPaths?.["safe-bash-command-op"]?.[0];
  const opDeclarations = opEntry ? dirname(opEntry) : undefined;
  const localOpDeclarations = join(root, "dist/internal/op");
  const declarationImports = context => source => {
    const outputFile = join(parsed.options.declarationDir ?? parsed.options.outDir, relative(parsed.options.rootDir, source.fileName));
    let target = relative(dirname(outputFile), join(localOpDeclarations, "index.js")).split(sep).join("/");
    if (!target.startsWith(".")) target = "./" + target;
    const rewrite = literal => opEntry && literal && ts.isStringLiteral(literal) && literal.text === "safe-bash-command-op"
      ? context.factory.createStringLiteral(target) : literal;
    const visit = node => {
      if (ts.isImportDeclaration(node)) return context.factory.updateImportDeclaration(node, node.modifiers, node.importClause, rewrite(node.moduleSpecifier), node.attributes);
      if (ts.isExportDeclaration(node)) return context.factory.updateExportDeclaration(node, node.modifiers, node.isTypeOnly, node.exportClause, rewrite(node.moduleSpecifier), node.attributes);
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return context.factory.updateImportTypeNode(node, context.factory.updateLiteralTypeNode(node.argument, rewrite(node.argument.literal)), node.attributes, node.qualifier, node.typeArguments, node.isTypeOf);
      return ts.visitEachChild(node, visit, context);
    };
    return ts.visitNode(source, visit);
  };
  let emitted;
  try { emitted = program.emit(undefined, undefined, undefined, undefined, { afterDeclarations: [declarationImports] }); }
  catch (error) { throw emissionFailed ? emissionFailure : error; }
  if (emissionFailed) throw emissionFailure;
  if (opDeclarations && parsed.options.declaration && !emitted.emitSkipped) {
    for (const source of program.getSourceFiles()) {
      if (!source.isDeclarationFile || !below(opDeclarations, source.fileName)) continue;
      let changed = false;
      const canonicalImports = context => tree => {
        const visit = node => {
          if (ts.isStringLiteral(node) && node.text.startsWith(".") && (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent) || ts.isLiteralTypeNode(node.parent) && ts.isImportTypeNode(node.parent.parent))) {
            const linked = resolve(dirname(source.fileName), node.text);
            if (!below(opDeclarations, linked)) {
              const entry = Object.entries(peerPaths).find(([, paths]) => paths.some(path => path === linked || path.endsWith(".d.ts") && path.slice(0, -5) + ".js" === linked));
              assert.ok(entry, "relocated op import must resolve to an admitted declaration export");
              changed = true;
              return context.factory.createStringLiteral(entry[0]);
            }
          }
          return ts.visitEachChild(node, visit, context);
        };
        return ts.visitNode(tree, visit);
      };
      const transformed = ts.transform(source, [canonicalImports]);
      try {
        host.writeFile(join(localOpDeclarations, relative(opDeclarations, source.fileName)), changed ? ts.createPrinter().printFile(transformed.transformed[0]) : source.text, false);
      } finally { transformed.dispose(); }
    }
  }
  const allDiagnostics = ts.sortAndDeduplicateDiagnostics([...diagnostics, ...emitted.diagnostics]);
  report(allDiagnostics);
  if (parsed.options.listFiles) for (const source of program.getSourceFiles()) write(source.fileName + "\n");
  if (parsed.options.listEmittedFiles) for (const path of emittedFiles) write("TSFILE: " + path + "\n");
  checkCancellation();
  return { status: allDiagnostics.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error) ? (emitted.emitSkipped ? 1 : 2) : 0, rootNames: parsed.fileNames, emittedFiles, ...(optional ? inputs.bindings() : {}) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = (await buildPackage({ args: process.argv.slice(2) })).status; }
  catch (error) { console.error(error); process.exitCode = 1; }
}
