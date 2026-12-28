import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { finalizeBundledRuntime } from "./finalize-safe-bash-runtime.mjs";
import { deduplicateBundledPackages } from "./dedupe-bundled-packages.mjs";

export const sourceMapSuffixes = [".js.map", ".mjs.map", ".cjs.map", ".d.ts.map", ".d.mts.map", ".d.cts.map"];

// These specific development paths are unused by runtime and public exports.
// Do not remove test-named directories generally: Ruby's lib/test is runtime.
export const developmentArtifactPaths = [
  // Rust links this prepared image at build time; the JavaScript bundle uses platform/.
  "node_modules/safe-bash-command-node/dist/native",
  // Not exported by SheetJS; its CommonJS, ESM and browser runtimes remain.
  "node_modules/@e965/xlsx/dist/xlsx.extendscript.js",
  "node_modules/@e965/xlsx/dist/xlsx.full.min.map",
  "node_modules/@e965/xlsx/dist/xlsx.core.min.map",
  "node_modules/@e965/xlsx/dist/xlsx.mini.min.map",
  // SafeJS ships all locales in its generated numberformat.js; these are build inputs.
  "node_modules/@formatjs/intl-numberformat/locale-data",
  "node_modules/@poe-code/safe-js/dist/node_modules/@formatjs/intl-numberformat/locale-data",
  "node_modules/safe-bash-command-ssconvert/dist/testing",
  "node_modules/safe-bash-command-imagemagick/dist/builtin-patterns-fixtures.js",
  "node_modules/safe-bash-command-imagemagick/dist/builtin-patterns-fixtures.d.ts",
  "node_modules/safe-bash-command-htmlq/dist/independent-fixtures.js",
  "node_modules/safe-bash-command-htmlq/dist/independent-fixtures.d.ts",
  "node_modules/@poe-code/spreadsheet-engine/dist/formulas/functions/byte-case-fixtures.js",
  "node_modules/@poe-code/spreadsheet-engine/dist/formulas/functions/byte-case-fixtures.d.ts",
  "node_modules/@poe-code/spreadsheet-engine/dist/formulas/byte-string-fixtures.js",
  "node_modules/@poe-code/spreadsheet-engine/dist/formulas/byte-string-fixtures.d.ts",
  "node_modules/@poe-code/spreadsheet-engine/dist/formulas/byte-string-info-fixtures.js",
  "node_modules/@poe-code/spreadsheet-engine/dist/formulas/byte-string-info-fixtures.d.ts",
  "node_modules/@poe-code/spreadsheet-engine/dist/encoding/byte-text-fixtures.js",
  "node_modules/@poe-code/spreadsheet-engine/dist/encoding/byte-text-fixtures.d.ts",
  "node_modules/@poe-code/spreadsheet-engine/dist/formulas/perl-540-fixtures.js",
  "node_modules/@poe-code/spreadsheet-engine/dist/formulas/perl-540-fixtures.d.ts",
  "node_modules/toolcraft-design/dist/explorer/render/test-fixtures.js",
  "node_modules/toolcraft-design/dist/explorer/render/test-fixtures.d.ts",
  "node_modules/toolcraft-design/dist/terminal-markdown/testing/theme-render-fixture.js",
  "node_modules/toolcraft-design/dist/terminal-markdown/testing/theme-render-fixture.d.ts",
  "node_modules/@poe-code/safe-js/dist/node_modules/toolcraft-design/dist/explorer/render/test-fixtures.js",
  "node_modules/@poe-code/safe-js/dist/node_modules/toolcraft-design/dist/explorer/render/test-fixtures.d.ts",
  "node_modules/@poe-code/safe-js/dist/node_modules/toolcraft-design/dist/terminal-markdown/testing/theme-render-fixture.js",
  "node_modules/@poe-code/safe-js/dist/node_modules/toolcraft-design/dist/terminal-markdown/testing/theme-render-fixture.d.ts",
  "node_modules/@modelcontextprotocol/sdk/dist/esm/examples",
  "node_modules/@modelcontextprotocol/sdk/dist/cjs/examples",
  "node_modules/@poe-code/safe-js/dist/node_modules/@modelcontextprotocol/sdk/dist/esm/examples",
  "node_modules/@poe-code/safe-js/dist/node_modules/@modelcontextprotocol/sdk/dist/cjs/examples",
  "node_modules/fengari/test",
  "node_modules/entities/src",
  "node_modules/htmlparser2/src",
  "node_modules/@noble/ciphers/src",
  "node_modules/@noble/hashes/src",
  "node_modules/@poe-code/safe-js/dist/node_modules/@noble/hashes/src",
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
  "node_modules/fast-uri/types/index.test-d.ts",
  "node_modules/@poe-code/safe-js/dist/node_modules/fast-uri/types/index.test-d.ts",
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
  "node_modules/@poe-code/safe-js/dist/node_modules/hyperdyperid/lib/__tests__",
  "node_modules/isexe/test",
  "node_modules/isexe/.npmignore",
  "node_modules/json-schema-traverse/spec",
  "node_modules/@poe-code/safe-js/dist/node_modules/json-schema-traverse/spec",
  "node_modules/linebreak/node_modules/base64-js/test",
  "node_modules/math-intrinsics/test",
  "node_modules/object-inspect/test",
  "node_modules/pdf-lib/node_modules/tslib/test",
  "node_modules/pdf-lib/src",
  // Byte-identical to the retained dist/UPNG.min.js declared by unpkg.
  "node_modules/@pdf-lib/upng/dist/UPNG.js",
  // These Pako copies load index.js and lib/, never their standalone browser bundles.
  "node_modules/@pdf-lib/fontkit/node_modules/pako/dist",
  "node_modules/@pdf-lib/standard-fonts/node_modules/pako/dist",
  "node_modules/@pdf-lib/upng/node_modules/pako/dist",
  "node_modules/pdf-lib/node_modules/pako/dist",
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
  // TypeScript incremental build caches; retain the domain parsers and suffix data.
  "node_modules/tldts/dist/cjs/tsconfig.tsbuildinfo",
  "node_modules/tldts/dist/es6/tsconfig.bundle.tsbuildinfo",
  "node_modules/tldts-core/dist/cjs/tsconfig.tsbuildinfo",
  "node_modules/tldts-core/dist/es6/tsconfig.bundle.tsbuildinfo",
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
      if (entry.isDirectory()) {
        if (entry.name === ".github" && fs.existsSync(path.join(current, "package.json"))) {
          fs.rmSync(filename, { recursive: true });
        } else pending.push(filename);
      } else if (entry.isFile() && sourceMapSuffixes
        .some(suffix => entry.name.endsWith(suffix))) fs.rmSync(filename);
    }
  }
  const { name } = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
  const safeJs = name === "@poe-platform/safe-js" ? directory
    : name === "@poe-platform/safe-bash" ? path.join(directory, "dist/node_modules/@poe-code/safe-js") : undefined;
  if (safeJs) {
    // SafeJS uses agent-spawn without the config schema compiler. Keep its declarations and licenses.
    for (const filename of ["ts-morph/dist/ts-morph.js", "@ts-morph/common/dist/ts-morph-common.js", "@ts-morph/common/dist/typescript.js"]) {
      fs.rmSync(path.join(safeJs, "dist/node_modules", filename), { force: true });
    }
  }
  deduplicateBundledPackages(path.join(directory, "dist"));
  if (name !== "@poe-platform/safe-bash") return;
  finalizeBundledRuntime(directory);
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
