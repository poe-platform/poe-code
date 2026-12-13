import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripWasmDebug } from "./strip-wasm-debug.mjs";
import { shareBundledFontData } from "../packages/safe-bash/scripts/share-bundled-font-data.mjs";

export const sourceMapSuffixes = [".js.map", ".mjs.map", ".cjs.map", ".d.ts.map", ".d.mts.map", ".d.cts.map"];

// These specific development paths are unused by runtime and public exports.
// Do not remove test-named directories generally: Ruby's lib/test is runtime.
export const developmentArtifactPaths = [
  // SafeJS ships all locales in its generated numberformat.js; these are build inputs.
  "node_modules/@formatjs/intl-numberformat/locale-data",
  "node_modules/@poe-code/safe-js/dist/node_modules/@formatjs/intl-numberformat/locale-data",
  "node_modules/safe-bash-command-ssconvert/dist/testing",
  "node_modules/fengari/test",
  "node_modules/entities/src/decode.spec.ts",
  "node_modules/entities/src/encode.spec.ts",
  "node_modules/entities/src/escape.spec.ts",
  "node_modules/entities/src/index.spec.ts",
  "node_modules/htmlparser2/src/__fixtures__",
  "node_modules/htmlparser2/src/__snapshots__",
  "node_modules/htmlparser2/src/FeedHandler.spec.ts",
  "node_modules/htmlparser2/src/index.spec.ts",
  "node_modules/htmlparser2/src/Parser.events.spec.ts",
  "node_modules/htmlparser2/src/Parser.spec.ts",
  "node_modules/htmlparser2/src/Tokenizer.spec.ts",
  "node_modules/htmlparser2/src/WritableStream.spec.ts",
  "node_modules/zod/src/v3/tests",
  "node_modules/zod/src/v3/benchmarks",
  "node_modules/zod/src/v4/classic/tests",
  "node_modules/zod/src/v4/core/tests",
  "node_modules/zod/src/v4/mini/tests",
  "node_modules/path-browserify/test",
  "node_modules/@poe-code/safe-js/dist/node_modules/path-browserify/test",
  "node_modules/qs/test",
  "node_modules/fast-uri/test",
  "node_modules/fast-uri/benchmark",
  "node_modules/@lezer/javascript/test",
  "node_modules/@lezer/yaml/test",
  "node_modules/@lezer/css/test",
  "node_modules/@lezer/html/test",
  "node_modules/@lezer/json/test",
  "node_modules/call-bind-apply-helpers/test",
  "node_modules/call-bound/test",
  "node_modules/dunder-proto/test",
  "node_modules/es-define-property/test",
  "node_modules/es-errors/test",
  "node_modules/es-object-atoms/test",
  "node_modules/function-bind/test",
  "node_modules/get-intrinsic/test",
  "node_modules/get-proto/test",
  "node_modules/gopd/test",
  "node_modules/has-symbols/test",
  "node_modules/hyperdyperid/lib/__tests__",
  "node_modules/isexe/test",
  "node_modules/json-schema-traverse/spec",
  "node_modules/linebreak/node_modules/base64-js/test",
  "node_modules/math-intrinsics/test",
  "node_modules/object-inspect/test",
  "node_modules/pdf-lib/node_modules/tslib/test",
  "node_modules/setprototypeof/test",
  "node_modules/side-channel-list/test",
  "node_modules/side-channel-map/test",
  "node_modules/side-channel-weakmap/test",
  "node_modules/side-channel/test",
  "node_modules/tiny-inflate/test",
  "node_modules/tsyringe/node_modules/tslib/test",
  "node_modules/unicode-trie/test",
  "node_modules/object-inspect/test-core-js.js",
  "node_modules/@bjorn3/browser_wasi_shim/dist/tsconfig.tsbuildinfo",
  "node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/ruby/gems/4.0.0/gems/minitest-6.0.0/test",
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
  delete result.poeCode;
  delete result.scripts;
  delete result.devDependencies;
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
  const { name } = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
  if (name !== "@poe-platform/safe-bash") return;
  // Keep the calendar pair together; dependency-free leaves qualify
  // independently. Retain complete canonical packages, including types/licenses.
  const modules = path.join(directory, "dist/node_modules");
  for (const group of [
    [["moment", "2.31.0"], ["moment-timezone", "0.6.6"]],
    [["zod", "4.1.8"]], [["hyperdyperid", "1.2.0"]],
    [["hono", "4.12.34"]], [["yaml", "2.9.0"]], [["@noble/hashes", "2.4.0"]], [["jose", "6.2.3"]]
  ]) {
    const copies = group.map(([name, version]) => ({
      name, version, outer: path.join(modules, name), nested: path.join(modules, "@poe-code/safe-js/dist/node_modules", name)
    }));
    if (copies.every(({ name, version, outer, nested }) => {
      if (["@poe-code/safe-js/node_modules", "@poe-code/node_modules"].some(parent => fs.existsSync(path.join(modules, parent, name)))) return false;
      for (const root of [outer, nested]) {
        if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()
          || !fs.existsSync(path.join(root, "package.json"))) return false;
        const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
        if (manifest.name !== name || manifest.version !== version) return false;
        if (group.length === 1 && Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies }).length) return false;
      }
      const files = fs.readdirSync(nested, { recursive: true }).sort();
      if (JSON.stringify(files) !== JSON.stringify(fs.readdirSync(outer, { recursive: true }).sort())) return false;
      return files.every(filename => {
        const left = path.join(nested, filename), right = path.join(outer, filename);
        const original = fs.lstatSync(left), canonical = fs.lstatSync(right);
        return original.mode === canonical.mode && (original.isDirectory() && canonical.isDirectory()
          || original.isFile() && canonical.isFile() && fs.readFileSync(left).equals(fs.readFileSync(right)));
      });
    })) for (const { nested } of copies) fs.rmSync(nested, { recursive: true });
  }
  shareBundledFontData(directory);
  const python = path.join(directory, "dist/node_modules/@antonz/python-wasi/dist/python.wasm");
  if (fs.existsSync(python)) {
    const original = fs.readFileSync(python);
    const stripped = stripWasmDebug(original);
    if (stripped !== original) fs.writeFileSync(python, stripped);
  }
  const media = path.join(directory, "dist/node_modules/@poe-code/media-codecs");
  const mediaManifest = path.join(media, "package.json");
  if (fs.existsSync(mediaManifest)) {
    const { name, version } = JSON.parse(fs.readFileSync(mediaManifest, "utf8"));
    if (name === "@poe-platform/media-codecs" && (version === "0.0.1" || version === "0.0.13" || version === "0.0.14")) {
      const source = version === "0.0.14"
        ? "https://github.com/poe-platform/poe-code/tree/b3e2d8ca7247ef3b4136df1ea0f1fc73befc48d1/packages/media-codecs"
        : "https://github.com/poe-platform/poe-code/tree/2997749814b9bbb0f5d09e33a48a49249c502718/packages/media-codecs";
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

export function bundledRuntimeNodes(manifest, dependencies) {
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
  return [...selected].map(location => nodes.get(location));
}

export function finalizePublicPackage(directory, dependencies) {
  const root = path.resolve(directory);
  const filename = path.join(root, "package.json");
  const manifest = JSON.parse(fs.readFileSync(filename, "utf8"));
  const selected = bundledRuntimeNodes(manifest, dependencies);
  assert.ok(!fs.existsSync(path.join(root, "dist/node_modules")), "Bundled runtime destination already exists");
  for (const node of selected) {
    const destination = path.join(root, "dist", node.location);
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
