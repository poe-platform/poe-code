import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stripWasmDebug } from "./strip-wasm-debug.mjs";
import { shareBundledFontData, shareBundledPrintFontData } from "../packages/safe-bash/scripts/share-bundled-font-data.mjs";

export function finalizeBundledRuntime(directory) {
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
