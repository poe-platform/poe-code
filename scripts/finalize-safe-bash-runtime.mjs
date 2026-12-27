import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { stripWasmDebug } from "./strip-wasm-debug.mjs";
import { shareBundledFontData, shareBundledPrintFontData } from "../packages/safe-bash/scripts/share-bundled-font-data.mjs";

export function finalizeBundledRuntime(directory) {
  // Keep grouped dependency closures together; dependency-free leaves qualify
  // independently. Retain complete canonical packages, including types/licenses.
  const modules = path.join(directory, "dist/node_modules");
  // Static JSON imports let downstream standalone bundles retain CSS-tree's data.
  const cssTree = path.join(modules, "css-tree");
  if (fs.existsSync(path.join(cssTree, "package.json"))) {
    const { name, version } = JSON.parse(fs.readFileSync(path.join(cssTree, "package.json"), "utf8"));
    assert.equal(name, "css-tree", "Unexpected CSS-tree package");
    assert.equal(version, "3.2.1", "Requalify bundled CSS-tree JSON imports after an upgrade");
    for (const [file, imports] of [
      ["data-patch", [["patch", "../data/patch.json"]]],
      ["data", [["mdnAtrules", "mdn-data/css/at-rules.json"], ["mdnProperties", "mdn-data/css/properties.json"], ["mdnSyntaxes", "mdn-data/css/syntaxes.json"]]],
      ["version", [["metadata", "../package.json"]]]
    ]) {
      const filename = path.join(cssTree, "lib", file + ".js");
      let source = fs.readFileSync(filename, "utf8")
        .replace("import { createRequire } from 'module';\n", "")
        .replace("const require = createRequire(import.meta.url);\n", "");
      for (const [binding, target] of imports) {
        const statement = `import ${binding} from '${target}' with { type: 'json' };`;
        source = source.replace(file === "version" ? `export const { version } = require('${target}');` : `const ${binding} = require('${target}');`,
          statement + (file === "version" ? "\nexport const { version } = metadata;" : ""));
        assert.ok(source.includes(statement), "Unexpected CSS-tree JSON loader: " + filename);
      }
      assert.ok(!source.includes("createRequire") && !source.includes("require("), "Unbundled CSS-tree JSON loader: " + filename);
      fs.writeFileSync(filename, source);
    }
  }

  for (const group of [
    [["@modelcontextprotocol/sdk", "1.32.3"], ["ajv", "8.20.0"]],
    [["moment", "2.31.0"], ["moment-timezone", "0.6.6"]],
    [["zod", "4.6.7"]], [["hyperdyperid", "1.2.0"]],
    [["hono", "4.13.28"]], [["yaml", "2.9.0"]], [["@noble/hashes", "2.4.0"]], [["jose", "6.2.3"]],
    [["eventsource-parser", "3.1.0"]], [["fast-uri", "3.1.9"]], [["ip-address", "10.7.8"]], [["json-schema-typed", "8.0.2"]],
    [["jsonc-parser", "3.3.1"]], [["mime-db", "1.54.0"]], [["object-inspect", "1.13.4"]], [["tslib", "2.8.1"]],
    [["toolcraft-schema", "0.0.1", "@poe-platform/toolcraft-schema"]]
  ]) {
    const copies = group.map(([name, version, publishedName = name]) => ({
      name, version, publishedName, outer: path.join(modules, name), nested: path.join(modules, "@poe-code/safe-js/dist/node_modules", name)
    }));
    // A grouped runtime moves only with its complete, identical dependency closure.
    let complete = true;
    if (group.length > 1) for (const { outer, nested } of copies) {
      if (!fs.existsSync(path.join(nested, "package.json")) || !fs.existsSync(path.join(outer, "package.json"))) {
        complete = false;
        break;
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(nested, "package.json"), "utf8"));
      for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
        const resolved = [outer, nested].map(root => createRequire(path.resolve(root, "package.json")).resolve.paths(name)
          .map(parent => path.join(parent, name))
          .find(candidate => fs.existsSync(path.join(candidate, "package.json"))));
        if (!resolved[0] || !resolved[1]) {
          if (resolved[0] !== resolved[1] || !(name in (manifest.optionalDependencies ?? {}) || manifest.peerDependenciesMeta?.[name]?.optional)) complete = false;
          continue;
        }
        if (resolved[0] === resolved[1]) continue;
        const [canonical, bundled] = resolved;
        const relative = path.relative(modules, canonical);
        if (relative.startsWith("..") || relative !== path.relative(path.join(modules, "@poe-code/safe-js/dist/node_modules"), bundled)) {
          complete = false;
          continue;
        }
        if (!copies.some(copy => path.resolve(copy.nested) === bundled)) {
          const dependency = JSON.parse(fs.readFileSync(path.join(bundled, "package.json"), "utf8"));
          copies.push({ name, version: dependency.version, publishedName: dependency.name, outer: canonical, nested: bundled });
        }
      }
    }
    if (complete && copies.every(({ name, version, publishedName, outer, nested }) => {
      if (["@poe-code/safe-js/node_modules", "@poe-code/node_modules"].some(parent => fs.existsSync(path.join(modules, parent, name)))) return false;
      for (const root of [outer, nested]) {
        if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()
          || !fs.existsSync(path.join(root, "package.json"))) return false;
        const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
        if (manifest.name !== publishedName || manifest.version !== version) return false;
        if (group.length === 1 && Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies }).length) return false;
      }
      const files = fs.readdirSync(nested, { recursive: true }).sort();
      if (JSON.stringify(files) !== JSON.stringify(fs.readdirSync(outer, { recursive: true }).sort())) return false;
      return files.every(filename => {
        const left = path.join(nested, filename), right = path.join(outer, filename);
        const original = fs.lstatSync(left), canonical = fs.lstatSync(right);
        // Packing normalizes read/write permissions; executable bits remain significant.
        return (original.mode & 0o111) === (canonical.mode & 0o111) && (original.isDirectory() && canonical.isDirectory()
          || original.isFile() && canonical.isFile() && fs.readFileSync(left).equals(fs.readFileSync(right)));
      });
    })) for (const { nested } of copies) fs.rmSync(nested, { recursive: true, force: true });
  }
  // Compare complete packages before pruning unused alternative distributions.
  // Retain each package's main, module, unpkg, types and licenses.
  for (const filename of [
    "pdf-lib/yarn.lock", "@pdf-lib/upng/yarn.lock",
    "pdf-lib/dist/pdf-lib.js", "pdf-lib/dist/pdf-lib.esm.js", "pdf-lib/dist/pdf-lib.esm.min.js",
    "@pdf-lib/fontkit/dist/fontkit.es.min.js", "@pdf-lib/standard-fonts/dist/standard-fonts.js",
    "tldts/dist/index.cjs.min.js", "tldts/dist/index.esm.min.js", "tldts/dist/index.umd.min.js",
    "moment/min/locales.js"
  ]) {
    fs.rmSync(path.join(modules, filename), { force: true });
  }
  // These internal engine subpaths contain test vectors, never runtime imports
  // or Safe Bash public exports. Leave independently published engines unchanged.
  for (const [location, name, version, fixtures] of [
    ["@poe-code/image-ast", "@poe-platform/image-ast", "0.0.24", ["heif-fixtures", "legacy-heif-fixture"]],
    ["@poe-code/mp4-ast", "@poe-platform/mp4-ast", "0.0.2", ["caf-alac-fixture", "caf-ima-fixture"]],
    ["safe-bash-command-ffprobe/node_modules/@poe-code/mp4-ast", "@poe-platform/mp4-ast", "0.0.13", ["caf-alac-fixture", "caf-ima-fixture"]]
  ]) {
    const root = path.join(modules, location), filename = path.join(root, "package.json");
    if (!fs.existsSync(filename)) continue;
    const manifest = JSON.parse(fs.readFileSync(filename, "utf8"));
    if (manifest.name !== name || manifest.version !== version) continue;
    for (const stem of fixtures) {
      delete manifest.exports?.["./" + stem];
      for (const file of [`dist/${stem}.js`, `dist/${stem}.d.ts`, `dist/browser/${stem}.d.ts`]) {
        fs.rmSync(path.join(root, file), { force: true });
      }
    }
    fs.writeFileSync(filename, JSON.stringify(manifest, null, 2) + "\n");
  }
  shareBundledFontData(directory);
  shareBundledPrintFontData(directory);
  for (const runtime of ["@antonz/python-wasi/dist/python.wasm", "safe-bash-command-python/dist/vendor/python.wasm"]) {
    const python = path.join(modules, runtime);
    if (!fs.existsSync(python)) continue;
    const original = fs.readFileSync(python);
    const stripped = stripWasmDebug(original);
    if (stripped !== original) fs.writeFileSync(python, stripped);
  }
  const media = path.join(directory, "dist/node_modules/@poe-code/media-codecs");
  const mediaManifest = path.join(media, "package.json");
  if (fs.existsSync(mediaManifest)) {
    const { name, version } = JSON.parse(fs.readFileSync(mediaManifest, "utf8"));
    if (name === "@poe-platform/media-codecs" && (version === "0.0.1" || version === "0.0.13" || version === "0.0.14" || version === "0.0.30")) {
      const source = version === "0.0.30"
        ? "https://github.com/poe-platform/poe-code/tree/78b0658e4f53a210cfa082d13b929a116c75b85d/packages/media-codecs"
        : version === "0.0.14"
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
