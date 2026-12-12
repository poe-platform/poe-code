import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripCsvkitWasmDebug, stripWasmDebug } from "./strip-wasm-debug.mjs";
import { shareBundledFontData } from "../packages/safe-bash/scripts/share-bundled-font-data.mjs";

export const sourceMapSuffixes = [".js.map", ".mjs.map", ".cjs.map", ".d.ts.map", ".d.mts.map", ".d.cts.map"];

// These specific development paths are unused by runtime and public exports.
// Do not remove test-named directories generally: Ruby's lib/test is runtime.
export const developmentArtifactPaths = [
  "node_modules/safe-bash-command-ssconvert/dist/testing",
  "node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/libruby-static.a",
  "node_modules/fengari/test",
  "node_modules/zod/src/v3/tests",
  "node_modules/zod/src/v3/benchmarks",
  "node_modules/zod/src/v4/classic/tests",
  "node_modules/zod/src/v4/core/tests",
  "node_modules/zod/src/v4/mini/tests",
  "node_modules/qs/test",
  "node_modules/fast-uri/test",
  "node_modules/fast-uri/benchmark",
  "node_modules/@lezer/javascript/test",
  "node_modules/@lezer/yaml/test",
  "node_modules/@lezer/css/test",
  "node_modules/@lezer/html/test",
  "node_modules/@lezer/json/test",
];

export function publicBundledManifest(manifest) {
  const result = structuredClone(manifest);
  const bundled = result.bundleDependencies ?? result.bundledDependencies ?? [];
  assert.ok(Array.isArray(bundled), "Expected explicit bundled dependencies");
  for (const name of bundled) {
    delete result.dependencies?.[name];
    delete result.optionalDependencies?.[name];
  }
  // npm's publish-time normalization recreates '*' dependency requests from this list.
  delete result.bundleDependencies;
  delete result.bundledDependencies;
  return result;
}

export function removeDevelopmentArtifacts(directory) {
  for (const filename of developmentArtifactPaths) fs.rmSync(path.join(directory, "dist", filename), { recursive: true, force: true });
  const pending = [path.join(directory, "dist")];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const filename = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(filename);
      else if (entry.isFile() && sourceMapSuffixes
        .some(suffix => entry.name.endsWith(suffix))) fs.rmSync(filename);
    }
  }
  if (JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8")).name !== "@poe-platform/safe-bash") return;
  shareBundledFontData(directory);
  for (const filename of [
    "dist/node_modules/@antonz/python-wasi/dist/python.wasm",
    "dist/node_modules/safe-bash-command-ruby/dist/runtime/ruby.wasm"
  ]) {
    const target = path.join(directory, filename);
    if (!fs.existsSync(target)) continue;
    const original = fs.readFileSync(target);
    const stripped = stripWasmDebug(original);
    if (stripped !== original) fs.writeFileSync(target, stripped);
  }
  const csvkit = path.join(directory, "dist/node_modules/safe-bash-command-csvkit/dist/python-worker-source.js");
  if (fs.existsSync(csvkit)) {
    const original = fs.readFileSync(csvkit, "utf8");
    const stripped = stripCsvkitWasmDebug(original);
    if (stripped !== original) fs.writeFileSync(csvkit, stripped);
  }
  fs.rmSync(path.join(directory, "dist/node_modules/@formatjs/intl-numberformat/locale-data"), { recursive: true, force: true });
  const media = path.join(directory, "dist/node_modules/@poe-code/media-codecs");
  const mediaManifest = path.join(media, "package.json");
  if (fs.existsSync(mediaManifest)) {
    const { name, version } = JSON.parse(fs.readFileSync(mediaManifest, "utf8"));
    if (name === "@poe-platform/media-codecs" && (version === "0.0.1" || version === "0.0.13")) {
      const source = "https://github.com/poe-platform/poe-code/tree/2997749814b9bbb0f5d09e33a48a49249c502718/packages/media-codecs";
      const filename = path.join(media, "vendor/NOTICE.md");
      const notice = fs.readFileSync(filename, "utf8")
        .replace("sources are included in `sources/`; license texts are beside this notice.",
          "sources for this bundled distribution are available at the pinned source location\nbelow; license texts are beside this notice.")
        .replace("https://github.com/poe-platform/poe-code/tree/main/packages/media-codecs",
          source + "\n\nDownload the archives from `vendor/sources/` at that location into the local\n`vendor/sources/` directory before rebuilding. The included `../scripts/sources.json`\nand `../scripts/x264-sources.json` record their exact SHA-256 hashes; build scripts,\npatches, and instructions remain in `../scripts/`.")
        .replace("Its complete corresponding source is `sources/x264-c24e06c.tar.gz`;",
          "Its complete corresponding source is `vendor/sources/x264-c24e06c.tar.gz` at the pinned source location above;");
      assert.ok(notice.includes(source), "Missing pinned media source location");
      fs.writeFileSync(filename, notice);
      fs.rmSync(path.join(media, "vendor/sources"), { recursive: true, force: true });
    }
  }
}

export function finalizePublicPackage(directory, dependencies) {
  const root = path.resolve(directory);
  const filename = path.join(root, "package.json");
  const manifest = JSON.parse(fs.readFileSync(filename, "utf8"));
  const nodes = new Map(dependencies.map(node => [node.location, node]));
  const pending = (manifest.bundleDependencies ?? manifest.bundledDependencies ?? []).map(name => "node_modules/" + name);
  const selected = new Set();
  while (pending.length) {
    const location = pending.pop();
    if (selected.has(location)) continue;
    const node = nodes.get(location);
    assert.ok(node, "Missing bundled runtime dependency: " + location);
    selected.add(location);
    for (const name of Object.keys({ ...node.dependencies, ...node.optionalDependencies })) {
      const dependency = node.to.find(location => location.endsWith("node_modules/" + name));
      assert.ok(dependency || Object.hasOwn(node.optionalDependencies ?? {}, name), "Missing bundled runtime dependency: " + name);
      if (dependency) pending.push(dependency);
    }
  }
  assert.ok(!fs.existsSync(path.join(root, "dist/node_modules")), "Bundled runtime destination already exists");
  for (const location of selected) {
    const node = nodes.get(location);
    const destination = path.join(root, "dist", location);
    fs.mkdirSync(destination, { recursive: true });
    // Nested dependencies are selected separately; their whole node_modules
    // directories can also contain peers which npm would not bundle.
    for (const entry of fs.readdirSync(node.path)) {
      if (entry !== "node_modules") {
        fs.renameSync(path.join(node.path, entry), path.join(destination, entry));
      }
    }
  }
  removeDevelopmentArtifacts(root);
  fs.writeFileSync(filename, JSON.stringify(publicBundledManifest(manifest), null, 2) + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  finalizePublicPackage(process.argv[2], JSON.parse(fs.readFileSync(process.argv[3], "utf8")));
}
