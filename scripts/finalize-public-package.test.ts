import { describe, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { finalizePublicPackage, publicBundledManifest, removeDevelopmentArtifacts } from "./finalize-public-package.mjs";

vi.mock("node:fs", async () => ({ default: (await import("memfs")).fs }));

describe("standalone public npm artifacts", () => {
  it("omits Node's Rust build image while retaining its JavaScript runtime", () => {
    const root = "/package", command = root + "/dist/node_modules/safe-bash-command-node";
    vol.reset();
    vol.fromJSON({
      [root + "/package.json"]: JSON.stringify({name: "@poe-platform/safe-bash"}),
      [command + "/dist/native/snapshot.bin"]: "Rust build image",
      [command + "/dist/platform/index.js"]: "JavaScript runtime",
      [command + "/dist/platform/LICENSES.txt"]: "runtime licenses",
    });
    removeDevelopmentArtifacts(root);
    expect(fs.existsSync(command + "/dist/native")).toBe(false);
    expect(fs.readFileSync(command + "/dist/platform/index.js", "utf8")).toBe("JavaScript runtime");
    expect(fs.readFileSync(command + "/dist/platform/LICENSES.txt", "utf8")).toBe("runtime licenses");
  });
  it.each(["@poe-platform/safe-bash", "@poe-platform/safe-js"])("omits domain parser build caches while retaining runtime, data, declarations and licenses in %s", name => {
    const root = "/package", modules = root + "/dist/node_modules";
    vol.reset();
    vol.fromJSON({ [root + "/package.json"]: JSON.stringify({ name }) });
    const caches = [];
    for (const name of ["tldts", "tldts-core"]) {
      const directory = modules + "/" + name;
      vol.fromJSON({
        [directory + "/package.json"]: JSON.stringify({ name, main: "dist/cjs/index.js", module: "dist/es6/index.js", types: "dist/types/index.d.ts" }),
        [directory + "/dist/cjs/index.js"]: "CommonJS runtime",
        [directory + "/dist/es6/index.js"]: "ES module runtime",
        [directory + "/dist/es6/src/data/trie.js"]: "public suffix data",
        [directory + "/dist/types/index.d.ts"]: "public declarations",
        [directory + "/LICENSE"]: "MIT license"
      });
      for (const filename of ["dist/cjs/tsconfig.tsbuildinfo", "dist/es6/tsconfig.bundle.tsbuildinfo"]) {
        caches.push(directory + "/" + filename);
      }
    }
    const retained = vol.toJSON();
    vol.fromJSON(Object.fromEntries(caches.map(filename => [filename, "TypeScript incremental build cache"])));
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
  });
  it("makes CSS-tree JSON data available to standalone ESM bundles", () => {
    const root = "/package", css = root + "/dist/node_modules/css-tree";
    const loader = "import { createRequire } from 'module';\n\nconst require = createRequire(import.meta.url);\n";
    vol.reset();
    vol.fromJSON({
      [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
      [css + "/package.json"]: JSON.stringify({ name: "css-tree", version: "3.2.1" }),
      [css + "/lib/data-patch.js"]: loader + "const patch = require('../data/patch.json');\nexport default patch;\n",
      [css + "/lib/data.js"]: loader + "import patch from './data-patch.js';\n"
        + "const mdnAtrules = require('mdn-data/css/at-rules.json');\n"
        + "const mdnProperties = require('mdn-data/css/properties.json');\n"
        + "const mdnSyntaxes = require('mdn-data/css/syntaxes.json');\nexport default { patch, mdnAtrules, mdnProperties, mdnSyntaxes };\n",
      [css + "/lib/version.js"]: loader + "export const { version } = require('../package.json');\n",
      [css + "/data/patch.json"]: '{"properties":{"fill":"<color>"}}',
      [css + "/cjs/data.cjs"]: "module.exports = require('../data/patch.json');",
      [css + "/LICENSE"]: "CSS-tree license"
    });
    const original = vol.toJSON();
    removeDevelopmentArtifacts(root);
    for (const [file, binding, target] of [
      ["data-patch", "patch", "../data/patch.json"],
      ["data", "mdnAtrules", "mdn-data/css/at-rules.json"],
      ["data", "mdnProperties", "mdn-data/css/properties.json"],
      ["data", "mdnSyntaxes", "mdn-data/css/syntaxes.json"],
      ["version", "metadata", "../package.json"]
    ]) {
      const source = fs.readFileSync(css + "/lib/" + file + ".js", "utf8") as string;
      expect(source).toContain("import " + binding + " from '" + target + "' with { type: 'json' };");
      expect(source).not.toContain("createRequire");
      expect(source).not.toContain("require(");
    }
    expect(fs.readFileSync(css + "/lib/version.js", "utf8")).toContain("export const { version } = metadata;");
    for (const [filename, contents] of Object.entries(original)) {
      if (!filename.startsWith(css + "/lib/")) expect(fs.readFileSync(filename, "utf8")).toBe(contents);
    }
    const once = vol.toJSON();
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(once);
    fs.writeFileSync(css + "/package.json", JSON.stringify({ name: "css-tree", version: "3.2.2" }));
    expect(() => removeDevelopmentArtifacts(root)).toThrow("Requalify bundled CSS-tree JSON imports after an upgrade");
  });
  it("omits development fixtures from the root's bundled SafeJS while retaining runtime and licenses", () => {
    const root = "/package";
    const modules = root + "/dist/node_modules/@poe-code/safe-js/dist/node_modules";
    const fixtures = ["hyperdyperid/lib/__tests__/randomU32.spec.js", "json-schema-traverse/spec/fixtures/schema.js"];
    const retained = {
      [root + "/package.json"]: JSON.stringify({ name: "poe-code" }),
      [modules + "/hyperdyperid/lib/index.js"]: "identifier runtime",
      [modules + "/hyperdyperid/LICENSE"]: "identifier license",
      [modules + "/json-schema-traverse/index.js"]: "schema runtime",
      [modules + "/json-schema-traverse/LICENSE"]: "schema license"
    };
    vol.reset();
    vol.fromJSON({ ...retained, ...Object.fromEntries(fixtures.map(filename => [modules + "/" + filename, "test fixture"])) });
    removeDevelopmentArtifacts(root);
    for (const filename of fixtures) expect(fs.existsSync(modules + "/" + filename)).toBe(false);
    for (const [filename, contents] of Object.entries(retained)) expect(fs.readFileSync(filename, "utf8")).toBe(contents);
  });
  it.each(["@poe-platform/safe-js", "@poe-platform/safe-bash", "poe-code"])("omits only unreachable SafeJS compiler JavaScript from %s", name => {
    const root = "/package", modules = root + "/dist/node_modules";
    const nested = modules + "/@poe-code/safe-js/dist/node_modules";
    const compilerFiles = ["ts-morph/dist/ts-morph.js", "@ts-morph/common/dist/ts-morph-common.js", "@ts-morph/common/dist/typescript.js"];
    vol.reset();
    vol.fromJSON({ [root + "/package.json"]: JSON.stringify({ name }) });
    for (const parent of [modules, nested]) {
      for (const filename of compilerFiles) vol.fromJSON({ [parent + "/" + filename]: "compiler JavaScript" });
      for (const dependency of ["ts-morph", "@ts-morph/common"]) vol.fromJSON({
        [parent + "/" + dependency + "/package.json"]: JSON.stringify({ name: dependency }),
        [parent + "/" + dependency + "/lib/index.d.ts"]: "compiler declarations",
        [parent + "/" + dependency + "/LICENSE"]: "compiler license",
        [parent + "/" + dependency + "/dist/other.js"]: "other JavaScript"
      });
    }
    const expected = vol.toJSON();
    const selected = name === "@poe-platform/safe-js" ? modules : name === "@poe-platform/safe-bash" ? nested : undefined;
    if (selected) for (const filename of compilerFiles) delete expected[selected + "/" + filename];
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
  });
  it.each(["matching", "different write mode", "missing outer", "different version", "different runtime", "missing license", "different mode", "linked runtime", "shadowed package", "other package"])("shares only identical bundled calendar packages (%s)", condition => {
    const root = "/package", modules = root + "/dist/node_modules";
    const nested = modules + "/@poe-code/safe-js/dist/node_modules";
    vol.reset();
    vol.fromJSON({
      [root + "/package.json"]: JSON.stringify({ name: condition === "other package" ? "@poe-platform/safe-js" : "@poe-platform/safe-bash" }),
      [nested + "/unrelated/index.js"]: "unrelated runtime"
    });
    for (const [name, version, publishedName = name] of [["moment", "2.31.0"], ["moment-timezone", "0.6.6"]]) {
      for (const parent of [modules, nested]) {
        vol.fromJSON({
          [parent + "/" + name + "/package.json"]: JSON.stringify({ name, version }),
          [parent + "/" + name + "/index.js"]: 'module.exports = require("./data/zones.json");',
          [parent + "/" + name + "/index.d.ts"]: "export declare const zones: string[];",
          [parent + "/" + name + "/data/zones.json"]: '["America/New_York", "Europe/Warsaw"]',
          [parent + "/" + name + "/LICENSE"]: name + " license"
        });
      }
    }
    if (condition === "missing outer") fs.rmSync(modules + "/moment", { recursive: true });
    if (condition === "different version") fs.writeFileSync(modules + "/moment-timezone/package.json", JSON.stringify({ name: "moment-timezone", version: "0.6.7" }));
    if (condition === "different runtime") fs.writeFileSync(nested + "/moment/index.js", "different runtime");
    if (condition === "missing license") fs.unlinkSync(modules + "/moment/LICENSE");
    if (condition === "different mode") fs.chmodSync(nested + "/moment/index.js", 0o755);
    if (condition === "different write mode") {
      fs.chmodSync(modules + "/moment/index.js", 0o600);
      fs.chmodSync(nested + "/moment/index.js", 0o664);
    }
    if (condition === "shadowed package") vol.fromJSON({ [modules + "/@poe-code/safe-js/node_modules/moment/package.json"]: JSON.stringify({ name: "moment", version: "2.30.0" }) });
    if (condition === "linked runtime") {
      fs.unlinkSync(nested + "/moment/index.js");
      fs.symlinkSync(modules + "/moment/index.js", nested + "/moment/index.js");
    }
    const before = vol.toJSON();
    removeDevelopmentArtifacts(root);
    removeDevelopmentArtifacts(root);
    const expected = { ...before };
    if (condition === "matching" || condition === "different write mode") for (const filename of Object.keys(expected)) {
      if (["moment", "moment-timezone"].some(name => filename.startsWith(nested + "/" + name + "/"))) delete expected[filename];
    }
    expect(vol.toJSON()).toEqual(expected);
    expect(fs.existsSync(nested + "/moment")).toBe(condition !== "matching" && condition !== "different write mode");
    expect(fs.existsSync(nested + "/moment-timezone")).toBe(condition !== "matching" && condition !== "different write mode");
  });
  it("omits the unused combined locale file after comparing complete calendar packages", () => {
    const root = "/package", modules = root + "/dist/node_modules";
    const nested = modules + "/@poe-code/safe-js/dist/node_modules";
    vol.reset();
    vol.fromJSON({ [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }) });
    for (const parent of [modules, nested]) vol.fromJSON({
      [parent + "/moment/package.json"]: JSON.stringify({ name: "moment", version: "2.31.0", main: "moment.js", "jsnext:main": "dist/moment.js", typings: "moment.d.ts" }),
      [parent + "/moment/moment.js"]: "CommonJS runtime",
      [parent + "/moment/dist/moment.js"]: "ES module runtime",
      [parent + "/moment/min/locales.js"]: "unused combined locale distribution",
      [parent + "/moment/min/moment-with-locales.js"]: "browser runtime with locales",
      [parent + "/moment/locale/fr.js"]: "French locale",
      [parent + "/moment/moment.d.ts"]: "Moment declarations",
      [parent + "/moment/LICENSE"]: "Moment license",
      [parent + "/moment-timezone/package.json"]: JSON.stringify({ name: "moment-timezone", version: "0.6.6", main: "index.js", dependencies: { moment: "^2.29.4" }, jspm: { main: "builds/moment-timezone-with-data" } }),
      [parent + "/moment-timezone/index.js"]: "timezone runtime",
      [parent + "/moment-timezone/data/packed/latest.json"]: "historic and future timezone data",
      [parent + "/moment-timezone/builds/moment-timezone-with-data.js"]: "browser runtime with timezone data",
      [parent + "/moment-timezone/index.d.ts"]: "timezone declarations",
      [parent + "/moment-timezone/LICENSE"]: "timezone license"
    });
    const expected = vol.toJSON();
    for (const filename of Object.keys(expected)) {
      if (filename.startsWith(nested + "/")) delete expected[filename];
    }
    delete expected[modules + "/moment/min/locales.js"];
    expected[nested] = null;
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
  });
  it.each(["matching", "different dependency", "shadowed dependency", "missing dependency"])("shares the MCP dependency closure only when runtime resolution agrees (%s)", condition => {
    const root = "/package", modules = root + "/dist/node_modules";
    const nested = modules + "/@poe-code/safe-js/dist/node_modules";
    vol.reset();
    vol.fromJSON({ [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }) });
    for (const parent of [modules, nested]) for (const [name, version, dependencies, optionalDependencies] of [
      ["@modelcontextprotocol/sdk", "1.32.3", { ajv: "^8", common: "1.0.0" }, { absent: "1.0.0" }],
      ["ajv", "8.20.0", { child: "1.0.0" }, {}],
      ["child", "1.0.0", { ajv: "^8", grandchild: "1.0.0" }, {}]
    ] as const) vol.fromJSON({
      [parent + "/" + name + "/package.json"]: JSON.stringify({ name, version, dependencies, optionalDependencies }),
      [parent + "/" + name + "/index.js"]: "exports.value = 42;",
      [parent + "/" + name + "/index.d.ts"]: "export declare const value: number;",
      [parent + "/" + name + "/LICENSE"]: name + " license"
    });
    for (const parent of [modules, nested]) vol.fromJSON({
      [parent + "/child/node_modules/grandchild/package.json"]: JSON.stringify({ name: "grandchild", version: "1.0.0" }),
      [parent + "/child/node_modules/grandchild/index.js"]: "exports.value = 1;"
    });
    vol.fromJSON({ [modules + "/common/package.json"]: JSON.stringify({ name: "common", version: "1.0.0" }) });
    if (condition === "different dependency") fs.writeFileSync(nested + "/child/index.js", "different runtime");
    if (condition === "shadowed dependency") vol.fromJSON({
      [modules + "/@poe-code/safe-js/node_modules/child/package.json"]: JSON.stringify({ name: "child", version: "1.0.0" })
    });
    if (condition === "missing dependency") fs.rmSync(modules + "/child", { recursive: true });
    const before = vol.toJSON();
    removeDevelopmentArtifacts(root);
    removeDevelopmentArtifacts(root);
    const expected = { ...before };
    if (condition === "matching") {
      for (const filename of Object.keys(expected)) if (filename.startsWith(nested + "/")) delete expected[filename];
      expected[nested + "/@modelcontextprotocol"] = null;
    }
    expect(vol.toJSON()).toEqual(expected);
    expect(fs.existsSync(nested + "/@modelcontextprotocol/sdk")).toBe(condition !== "matching");
  });
  for (const [name, version, publishedName = name] of [
    ["zod", "4.6.7"], ["hyperdyperid", "1.2.0"], ["hono", "4.13.28"], ["yaml", "2.9.0"], ["@noble/hashes", "2.4.0"], ["jose", "6.2.3"],
    ["eventsource-parser", "3.1.0"], ["fast-uri", "3.1.9"], ["ip-address", "10.7.8"], ["json-schema-typed", "8.0.2"],
    ["jsonc-parser", "3.3.1"], ["mime-db", "1.54.0"], ["object-inspect", "1.13.4"], ["tslib", "2.8.1"],
    ["toolcraft-schema", "0.0.1", "@poe-platform/toolcraft-schema"]
  ]) {
    it.each(["matching", "missing outer", "different version", "dependent leaf", "shadowed package"])(`shares the qualified ${name} leaf independently (%s)`, condition => {
      const root = "/package", modules = root + "/dist/node_modules";
      const nested = modules + "/@poe-code/safe-js/dist/node_modules";
      vol.reset();
      vol.fromJSON({
        [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
        [nested + "/unrelated/index.js"]: "unrelated runtime"
      });
      for (const parent of [modules, nested]) vol.fromJSON({
        [parent + "/" + name + "/package.json"]: JSON.stringify({ name: publishedName, version, dependencies: condition === "dependent leaf" ? { other: "1.0.0" } : {} }),
        [parent + "/" + name + "/index.js"]: "exports.value = 42;",
        [parent + "/" + name + "/index.d.ts"]: "export declare const value: number;",
        [parent + "/" + name + "/LICENSE"]: name + " license"
      });
      if (name === "@noble/hashes") for (const parent of [modules, nested]) vol.fromJSON({
        [parent + "/" + name + "/src/index.ts"]: "export const value = 42;"
      });
      if (condition === "missing outer") fs.rmSync(modules + "/" + name, { recursive: true });
      if (condition === "different version") fs.writeFileSync(modules + "/" + name + "/package.json", JSON.stringify({ name: publishedName, version: "9.9.9" }));
      if (condition === "shadowed package") vol.fromJSON({ [modules + "/@poe-code/node_modules/" + name + "/package.json"]: JSON.stringify({ name, version }) });
      const expected = vol.toJSON();
      if (name === "@noble/hashes") for (const parent of [modules, nested]) delete expected[parent + "/" + name + "/src/index.ts"];
      if (condition === "matching") for (const filename of Object.keys(expected)) {
        if (filename.startsWith(nested + "/" + name + "/")) delete expected[filename];
      }
      if (condition === "matching" && name.startsWith("@")) expected[nested + "/" + name.split("/")[0]] = null;
      removeDevelopmentArtifacts(root);
      removeDevelopmentArtifacts(root);
      expect(vol.toJSON()).toEqual(expected);
      expect(fs.existsSync(nested + "/" + name)).toBe(condition !== "matching");
    });
  }
  it.each([
    ["@poe-platform/safe-js", "dist"],
    ["@poe-platform/safe-bash", "dist/node_modules/@poe-code/safe-js/dist"]
  ])("omits duplicate NumberFormat build input from %s while keeping generated locales and types", (name, runtime) => {
    const root = "/package";
    const dependency = runtime + "/node_modules/@formatjs/intl-numberformat";
    const retained = {
      "package.json": JSON.stringify({ name }),
      [runtime + "/intl-data/dist/numberformat.js"]: "all generated locale data",
      [runtime + "/intl-data/dist/numberformat-engine.js"]: "generated runtime engine",
      [runtime + "/intl-data/dist/numberformat-engine.d.ts"]: 'export { NumberFormat } from "@formatjs/intl-numberformat";',
      [dependency + "/index.d.ts"]: "NumberFormat declarations",
      [dependency + "/index.js"]: "NumberFormat runtime",
      [dependency + "/LICENSE.md"]: "FormatJS license",
      [runtime + "/node_modules/unrelated/locale-data/en.js"]: "other runtime locale data"
    };
    vol.reset();
    vol.fromJSON(Object.fromEntries(Object.entries(retained).map(([filename, contents]) => [root + "/" + filename, contents])));
    fs.mkdirSync(root + "/" + dependency + "/locale-data", { recursive: true });
    fs.writeFileSync(root + "/" + dependency + "/locale-data/en.js", "original build input");
    removeDevelopmentArtifacts(root);
    expect(fs.existsSync(root + "/" + dependency + "/locale-data")).toBe(false);
    for (const [filename, contents] of Object.entries(retained)) {
      expect(fs.readFileSync(root + "/" + filename, "utf8")).toBe(contents);
    }
  });
  it("omits unused distribution variants while retaining declared runtime entries", () => {
    const root = "/package", modules = root + "/dist/node_modules";
    const packages = [
      { name: "pdf-lib", main: "cjs/index.js", module: "es/index.js", unpkg: "dist/pdf-lib.min.js", types: "cjs/index.d.ts" },
      { name: "@pdf-lib/fontkit", main: "dist/fontkit.umd.js", module: "dist/fontkit.es.js", unpkg: "dist/fontkit.umd.min.js", types: "fontkit.d.ts" },
      { name: "@pdf-lib/standard-fonts", main: "lib/index.js", module: "es/index.js", unpkg: "dist/standard-fonts.min.js", types: "lib/index.d.ts" }
    ];
    const retained = { [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
      [modules + "/other/dist/pdf-lib.js"]: "unqualified runtime",
      [modules + "/other/dist/index.umd.min.js"]: "unrelated browser runtime",
      [modules + "/tldts/package.json"]: JSON.stringify({ name: "tldts", version: "7.6.10", main: "dist/cjs/index.js", module: "dist/es6/index.js", types: "dist/types/index.d.ts" }),
      [modules + "/tldts/dist/cjs/index.js"]: "CommonJS runtime",
      [modules + "/tldts/dist/es6/index.js"]: "ES module runtime",
      [modules + "/tldts/dist/es6/src/data/trie.js"]: "public suffix runtime data",
      [modules + "/tldts/dist/types/index.d.ts"]: "public declarations",
      [modules + "/tldts/src/data/trie.ts"]: "original source",
      [modules + "/tldts/LICENSE"]: "MIT license" };
    for (const manifest of packages) Object.assign(retained, {
      [modules + "/" + manifest.name + "/package.json"]: JSON.stringify(manifest),
      [modules + "/" + manifest.name + "/LICENSE.md"]: "MIT license",
      ...Object.fromEntries([manifest.main, manifest.module, manifest.unpkg, manifest.types].map(file => [modules + "/" + manifest.name + "/" + file, file]))
    });
    vol.reset(); vol.fromJSON(retained);
    for (const file of ["pdf-lib/dist/pdf-lib.js", "pdf-lib/dist/pdf-lib.esm.js", "pdf-lib/dist/pdf-lib.esm.min.js",
      "@pdf-lib/fontkit/dist/fontkit.es.min.js", "@pdf-lib/standard-fonts/dist/standard-fonts.js",
      "tldts/dist/index.cjs.min.js", "tldts/dist/index.esm.min.js", "tldts/dist/index.umd.min.js"]) {
      vol.fromJSON({ [modules + "/" + file]: "unused standalone bundle" });
    }
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
  });
  it("omits SheetJS development maps and unused ExtendScript while retaining public entries", () => {
    const root = "/package", library = root + "/dist/node_modules/@e965/xlsx";
    const retained = {
      [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
      [library + "/package.json"]: JSON.stringify({ name: "@e965/xlsx", version: "0.20.3", main: "xlsx.js", module: "xlsx.mjs", unpkg: "dist/xlsx.full.min.js" }),
      [library + "/LICENSE"]: "SheetJS license",
      [library + "/xlsx.js"]: "CommonJS runtime",
      [library + "/xlsx.mjs"]: "ES module runtime",
      [library + "/types/index.d.ts"]: "declarations",
      ...Object.fromEntries(["full", "core", "mini"].map(kind => [library + "/dist/xlsx." + kind + ".min.js", kind + " browser runtime"])),
      [root + "/dist/node_modules/other/dist/xlsx.extendscript.js"]: "unrelated runtime"
    };
    vol.reset(); vol.fromJSON(retained);
    for (const filename of ["xlsx.full.min.map", "xlsx.core.min.map", "xlsx.mini.min.map", "xlsx.extendscript.js"]) {
      vol.fromJSON({ [library + "/dist/" + filename]: "unused development payload" });
    }
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
  });
  it("omits PDF development lockfiles while preserving runtime and unrelated locks", () => {
    const root = "/package", modules = root + "/dist/node_modules";
    const retained = { [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
      [modules + "/other/yarn.lock"]: "unqualified lock" };
    vol.reset();
    for (const name of ["pdf-lib", "@pdf-lib/upng"]) Object.assign(retained, {
      [modules + "/" + name + "/package.json"]: JSON.stringify({ name, main: "index.js" }),
      [modules + "/" + name + "/index.js"]: "runtime", [modules + "/" + name + "/LICENSE.md"]: "MIT license"
    });
    vol.fromJSON(retained);
    for (const name of ["pdf-lib", "@pdf-lib/upng"]) fs.writeFileSync(modules + "/" + name + "/yarn.lock", "development lock");
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
  });
  it("retains UPNG's declared entry points while omitting its duplicate browser bundle", () => {
    const root = "/package", upng = root + "/dist/node_modules/@pdf-lib/upng";
    const manifest = { name: "@pdf-lib/upng", version: "1.0.1", main: "cjs/UPNG.js", module: "UPNG.js", unpkg: "dist/UPNG.min.js", types: "index.d.ts" };
    const retained = {
      [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
      [upng + "/package.json"]: JSON.stringify(manifest),
      [upng + "/LICENSE"]: "MIT license",
      [root + "/dist/node_modules/other/dist/UPNG.js"]: "unqualified runtime",
      ...Object.fromEntries([manifest.main, manifest.module, manifest.unpkg, manifest.types].map(file => [upng + "/" + file, file]))
    };
    vol.reset();
    vol.fromJSON({ ...retained, [upng + "/dist/UPNG.js"]: retained[upng + "/" + manifest.unpkg] });
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(retained);
  });
  it("omits unused standalone Pako bundles while retaining each modular runtime and license", () => {
    const root = "/package", modules = root + "/dist/node_modules";
    const owners = ["@pdf-lib/fontkit", "@pdf-lib/standard-fonts", "@pdf-lib/upng", "pdf-lib"];
    vol.reset();
    vol.fromJSON({ [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
      [modules + "/other/node_modules/pako/dist/pako.js"]: "unqualified runtime" });
    for (const owner of owners) {
      const pako = modules + "/" + owner + "/node_modules/pako";
      vol.fromJSON({ [pako + "/package.json"]: JSON.stringify({ name: "pako", version: "1.0.11" }),
        [pako + "/index.js"]: 'module.exports = require("./lib/inflate");',
        [pako + "/lib/inflate.js"]: "modular compression runtime", [pako + "/LICENSE"]: "MIT and Zlib licenses" });
    }
    const expected = vol.toJSON();
    for (const owner of owners) for (const file of ["pako.js", "pako.min.js", "pako_deflate.js", "pako_deflate.min.js", "pako_inflate.js", "pako_inflate.min.js"]) {
      vol.fromJSON({ [modules + "/" + owner + "/node_modules/pako/dist/" + file]: "unused standalone browser bundle" });
    }
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
  });
  it.each([false, true])("omits internal media fixtures only from qualified engine versions (changed version: %s)", changedVersion => {
    const root = "/package", modules = root + "/dist/node_modules";
    const engines = [
      ["@poe-code/image-ast", "@poe-platform/image-ast", "0.0.24", ["heif-fixtures", "legacy-heif-fixture"]],
      ["@poe-code/mp4-ast", "@poe-platform/mp4-ast", "0.0.2", ["caf-alac-fixture", "caf-ima-fixture"]],
      ["safe-bash-command-ffprobe/node_modules/@poe-code/mp4-ast", "@poe-platform/mp4-ast", "0.0.13", ["caf-alac-fixture", "caf-ima-fixture"]]
    ] as const;
    vol.reset();
    vol.fromJSON({
      [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash", exports: { "./image-ast": "./dist/image-ast.js" } }),
      [root + "/dist/image-ast.js"]: 'export * from "@poe-code/image-ast";',
      [modules + "/other/dist/heif-fixtures.js"]: "unrelated fixture runtime"
    });
    for (const [location, name, version, fixtures] of engines) {
      const exports = { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" }, "./portable": "./dist/portable.js",
        ...Object.fromEntries(fixtures.map(stem => ["./" + stem, { types: `./dist/${stem}.d.ts`, import: `./dist/${stem}.js` }])) };
      vol.fromJSON({
        [modules + "/" + location + "/package.json"]: JSON.stringify({ name, version: changedVersion ? "9.9.9" : version, exports }),
        [modules + "/" + location + "/dist/index.js"]: "media runtime",
        [modules + "/" + location + "/dist/index.d.ts"]: "media types",
        [modules + "/" + location + "/dist/portable.js"]: "portable media runtime",
        [modules + "/" + location + "/LICENSE"]: "media license"
      });
      for (const stem of fixtures) for (const filename of [`dist/${stem}.js`, `dist/${stem}.d.ts`, `dist/browser/${stem}.d.ts`]) {
        vol.fromJSON({ [modules + "/" + location + "/" + filename]: "test data" });
      }
    }
    const expected = vol.toJSON();
    if (!changedVersion) for (const [location, , , fixtures] of engines) {
      const manifestPath = modules + "/" + location + "/package.json";
      const manifest = JSON.parse(expected[manifestPath] as string);
      for (const stem of fixtures) {
        delete manifest.exports["./" + stem];
        for (const filename of [`dist/${stem}.js`, `dist/${stem}.d.ts`, `dist/browser/${stem}.d.ts`]) delete expected[modules + "/" + location + "/" + filename];
      }
      expected[manifestPath] = JSON.stringify(manifest, null, 2) + "\n";
      expected[modules + "/" + location + "/dist/browser"] = null;
    }
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
  });
  it.each(["@antonz/python-wasi/dist/python.wasm", "safe-bash-command-python/dist/vendor/python.wasm"])("strips only debug sections from %s without changing its executable behavior", target => {
    const root = "/package";
    const executable = Buffer.from("0061736d010000000105016000017f0302010007070103616e7300000a06010400412a0b", "hex");
    const original = Buffer.concat([executable, Buffer.from([0, 13, 11]), Buffer.from(".debug_infox")]);
    target = "dist/node_modules/" + target;
    vol.reset();
    vol.fromJSON({ [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }) });
    for (const filename of [target, "dist/other.wasm"]) {
      fs.mkdirSync(root + "/" + filename.slice(0, filename.lastIndexOf("/")), { recursive: true });
      fs.writeFileSync(root + "/" + filename, original);
    }
    removeDevelopmentArtifacts(root);
    const result = fs.readFileSync(root + "/" + target);
    expect(result).toEqual(executable);
    const module = new WebAssembly.Module(result);
    expect((new WebAssembly.Instance(module).exports.ans as () => number)()).toBe(42);
    expect(fs.readFileSync(root + "/dist/other.wasm")).toEqual(original);
  });
  it.each([["0.0.1", true], ["0.0.13", true], ["0.0.14", true], ["0.0.30", true], ["0.0.2", false], ["0.0.15", false], ["0.0.31", false]] as const)("keeps corresponding media sources available for %s", (version, pinnedSources) => {
    const root = "/package";
    const media = root + "/dist/node_modules/@poe-code/media-codecs";
    vol.reset();
    vol.fromJSON({
      [root + "/package.json"]: JSON.stringify({ name: "@poe-platform/safe-bash" }),
      [root + "/dist/node_modules/@formatjs/intl-numberformat/locale-data/en.js"]: "build locale data",
      [root + "/dist/node_modules/@formatjs/intl-numberformat/index.d.ts"]: "public declarations",
      [media + "/package.json"]: JSON.stringify({ name: "@poe-platform/media-codecs", version }),
      [media + "/vendor/NOTICE.md"]: "sources are included in `sources/`; license texts are beside this notice.\nhttps://github.com/poe-platform/poe-code/tree/main/packages/media-codecs\nIts complete corresponding source is `sources/x264-c24e06c.tar.gz`;",
      [media + "/vendor/sources/ffmpeg.tar.xz"]: "corresponding source",
      [media + "/vendor/runtime.js"]: "runtime",
      [media + "/dist/index.d.ts"]: "public declarations",
      [media + "/vendor/codec.wasm"]: "compiled codec",
      [media + "/scripts/codec.c"]: "native source",
      [media + "/scripts/codec.patch"]: "build patch",
      [media + "/scripts/README.md"]: "build instructions",
      [media + "/vendor/LICENSE.x264"]: "license",
      [media + "/vendor/LICENSE.ffmpeg"]: "license",
      [media + "/scripts/sources.json"]: "build hashes",
      [media + "/scripts/x264-sources.json"]: "encoder build hashes",
      [media + "/scripts/build.mjs"]: "build recipe",
      [media + "/scripts/build-x264.mjs"]: "encoder build recipe"
    });
    const before = vol.toJSON();
    const memory = fs;
    removeDevelopmentArtifacts(root);
    expect(memory.existsSync(root + "/dist/node_modules/@formatjs/intl-numberformat/locale-data")).toBe(false);
    expect(memory.readFileSync(root + "/dist/node_modules/@formatjs/intl-numberformat/index.d.ts", "utf8")).toBe("public declarations");
    expect(memory.existsSync(media + "/vendor/sources/ffmpeg.tar.xz")).toBe(!pinnedSources);
    if (pinnedSources) {
      const notice = memory.readFileSync(media + "/vendor/NOTICE.md", "utf8").toString();
      expect(notice).toContain(version === "0.0.30"
        ? "78b0658e4f53a210cfa082d13b929a116c75b85d"
        : version === "0.0.14"
        ? "b3e2d8ca7247ef3b4136df1ea0f1fc73befc48d1"
        : "2997749814b9bbb0f5d09e33a48a49249c502718");
      expect(notice).toContain("Download the archives");
      expect(notice).not.toContain("sources are included");
      expect(notice).toContain("`vendor/sources/x264-c24e06c.tar.gz` at the pinned source location above");
    }
    const expected = { ...before };
    delete expected[root + "/dist/node_modules/@formatjs/intl-numberformat/locale-data/en.js"];
    if (pinnedSources) {
      delete expected[media + "/vendor/sources/ffmpeg.tar.xz"];
      expected[media + "/vendor/NOTICE.md"] = memory.readFileSync(media + "/vendor/NOTICE.md", "utf8").toString();
    }
    expect(vol.toJSON()).toEqual(expected);
    removeDevelopmentArtifacts(root);
    expect(vol.toJSON()).toEqual(expected);
  });
  it("stages the npm runtime closure before packing without unrelated peers", () => {
    const root = "/package";
    const manifest = { dependencies: { command: "1.0.0", "@poe-platform/safe-fs": "1.0.24" }, bundleDependencies: ["command"] };
    const commandManifest = { name: "@poe-platform/command", version: "1.0.0", poeCode: { safeLibraryExports: { "safe-bash": { "./command": "." } } }, scripts: { build: "tsc" }, devDependencies: { typescript: "6.0.2" } };
    vol.reset();
    vol.fromJSON({
      [root + "/package.json"]: JSON.stringify(manifest),
      [root + "/dist/index.js"]: 'export { value } from "command";',
      [root + "/node_modules/command/package.json"]: JSON.stringify(commandManifest),
      [root + "/node_modules/command/index.js"]: 'export { value } from "@fixture/nested";',
      [root + "/node_modules/command/node_modules/@fixture/nested/package.json"]: JSON.stringify({ name: "@fixture/nested", version: "1.0.0" }),
      [root + "/node_modules/command/node_modules/@fixture/nested/index.js"]: "export const value = 42;",
      [root + "/node_modules/command/node_modules/unrelated/package.json"]: "{}",
      [root + "/node_modules/peer/package.json"]: "{}"
    });
    const tree = [
      { location: "node_modules/command", path: root + "/node_modules/command", dependencies: { "@fixture/nested": "1.0.0" }, peerDependencies: { peer: "1.0.0" }, to: ["node_modules/command/node_modules/@fixture/nested", "node_modules/peer"] },
      { location: "node_modules/command/node_modules/@fixture/nested", path: root + "/node_modules/command/node_modules/@fixture/nested", optionalDependencies: { absent: "1.0.0" }, dependencies: { command: "1.0.0" }, to: ["node_modules/command"] },
      { location: "node_modules/peer", path: root + "/node_modules/peer", to: [] }
    ];
    const memory = fs;
    finalizePublicPackage(root, tree);
    expect(memory.readFileSync(root + "/dist/node_modules/command/package.json", "utf8")).toBe(JSON.stringify(commandManifest));
    expect(memory.readFileSync(root + "/dist/node_modules/command/index.js", "utf8")).toBe('export { value } from "@fixture/nested";');
    expect(memory.readFileSync(root + "/dist/node_modules/command/node_modules/@fixture/nested/index.js", "utf8")).toBe("export const value = 42;");
    expect(memory.existsSync(root + "/dist/node_modules/peer")).toBe(false);
    expect(memory.existsSync(root + "/dist/node_modules/command/node_modules/unrelated")).toBe(false);
    expect(JSON.parse(memory.readFileSync(root + "/package.json", "utf8").toString()).dependencies).toEqual({ "@poe-platform/safe-fs": "1.0.24" });
  });
  it("omits development payload while preserving executable code, types, runtime data and corresponding sources", () => {
    const root = "/archive/package";
    const retained = {
      "package.json": JSON.stringify({ name: "@poe-platform/safe-bash" }),
      "dist/index.js": "export const value = 42;",
      "dist/index.d.ts": "export declare const value: number;",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/ruby.wasm": "\0asm\x01\0\0\0",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/ruby/json.rb": "Ruby standard library",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/ruby/gems/test-unit/lib/test/unit.rb": "Ruby test library",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/ruby/gems/4.0.0/gems/minitest-6.0.0/lib/minitest/test.rb": "Minitest runtime",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/ruby/4.0.0/bundler/templates/newgem/test/minitest/test_helper.rb.tt": "Bundler template",
      "dist/node_modules/pdf-lib/package.json": JSON.stringify({ main: "cjs/index.js", module: "es/index.js", types: "cjs/index.d.ts", typesVersions: { "<=3.5": { "*": ["ts3.4/*"] } }, unpkg: "dist/pdf-lib.min.js" }),
      "dist/node_modules/pdf-lib/cjs/index.js": "PDF CommonJS runtime",
      "dist/node_modules/pdf-lib/es/index.js": "PDF ES module runtime",
      "dist/node_modules/pdf-lib/cjs/index.d.ts": "PDF declarations",
      "dist/node_modules/pdf-lib/ts3.4/cjs/index.d.ts": "PDF compatibility declarations",
      "dist/node_modules/pdf-lib/dist/pdf-lib.min.js": "PDF browser runtime",
      "dist/node_modules/pdf-lib/LICENSE.md": "PDF license",
      "dist/node_modules/zod/src/v4/core/index.ts": "exported source",
      "dist/node_modules/fengari/src/fengari.js": "Lua runtime",
      "dist/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js": "MCP client runtime",
      "dist/node_modules/@modelcontextprotocol/sdk/dist/cjs/server/index.d.ts": "MCP server declarations",
      "dist/node_modules/@modelcontextprotocol/sdk/LICENSE": "MCP license",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js": "nested MCP client runtime",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/@modelcontextprotocol/sdk/LICENSE": "nested MCP license",
      "dist/node_modules/entities/dist/esm/decode.js": "entity decoder",
      "dist/node_modules/entities/dist/commonjs/decode.d.ts": "decoder declarations",
      "dist/node_modules/entities/LICENSE": "decoder license",
      "dist/node_modules/htmlparser2/dist/esm/Parser.js": "HTML parser",
      "dist/node_modules/htmlparser2/LICENSE": "parser license",
      "dist/node_modules/@noble/ciphers/aes.js": "cipher runtime",
      "dist/node_modules/@noble/ciphers/aes.d.ts": "cipher declarations",
      "dist/node_modules/@noble/ciphers/LICENSE": "cipher license",
      "dist/node_modules/@noble/hashes/sha2.js": "hash runtime",
      "dist/node_modules/@noble/hashes/sha2.d.ts": "hash declarations",
      "dist/node_modules/@noble/hashes/LICENSE": "hash license",
      "dist/node_modules/path-browserify/index.js": "path runtime",
      "dist/node_modules/path-browserify/LICENSE": "path license",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/path-browserify/index.js": "nested path runtime",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/path-browserify/LICENSE": "nested path license",
      "dist/node_modules/fast-uri/index.js": "URI runtime",
      "dist/node_modules/fast-uri/package.json": JSON.stringify({ name: "fast-uri", main: "index.js" }),
      "dist/node_modules/fast-uri/types/index.d.ts": "URI declarations",
      "dist/node_modules/fast-uri/LICENSE": "URI license",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/fast-uri/index.js": "nested URI runtime",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/fast-uri/package.json": JSON.stringify({ name: "fast-uri", main: "index.js" }),
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/fast-uri/types/index.d.ts": "nested URI declarations",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/fast-uri/LICENSE": "nested URI license",
      "dist/node_modules/@lezer/javascript/dist/index.js": "parser runtime",
      "dist/node_modules/object-inspect/index.js": "inspection runtime",
      "dist/node_modules/@bjorn3/browser_wasi_shim/dist/index.js": "WASI runtime",
      "dist/node_modules/safe-bash-command-ruby/THIRD_PARTY_LICENSES.txt": "license",
      "dist/node_modules/safe-bash-command-ssconvert/dist/index.js": "spreadsheet runtime",
      "dist/node_modules/safe-bash-command-ssconvert/dist/index.d.ts": "spreadsheet declarations",
      "dist/node_modules/other/dist/testing/worker-runtime-fixture.js": "unrelated runtime",
      "dist/node_modules/safe-bash-command-imagemagick/dist/encoded-snapshots.js": "runtime image snapshots",
      "dist/node_modules/@poe-code/image-ast/dist/heif-fixtures.js": "explicitly exported fixture API",
      "dist/node_modules/other/data/world.map": "runtime data",
      "dist/node_modules/other/templates/.github/workflows/ci.yml": "runtime project template",
      "dist/node_modules/other/lib/runtime.a": "unrelated asset",
      "dist/node_modules/@poe-code/media-codecs/vendor/sources/ffmpeg.tar.xz": "corresponding sources",
      "dist/node_modules/@poe-code/media-codecs/vendor/NOTICE.md": "notice",
    };
    const omitted = [
      "dist/index.js.map",
      "dist/index.d.ts.map",
      "dist/node_modules/other/index.mjs.map",
      "dist/node_modules/other/index.cjs.map",
      "dist/node_modules/other/index.d.mts.map",
      "dist/node_modules/other/index.d.cts.map",
      "dist/node_modules/safe-bash-command-ssconvert/dist/testing/worker-runtime-fixture.js",
      "dist/node_modules/safe-bash-command-imagemagick/dist/builtin-patterns-fixtures.js",
      "dist/node_modules/safe-bash-command-imagemagick/dist/builtin-patterns-fixtures.d.ts",
      "dist/node_modules/safe-bash-command-htmlq/dist/independent-fixtures.js",
      "dist/node_modules/safe-bash-command-htmlq/dist/independent-fixtures.d.ts",
      "dist/node_modules/@poe-code/spreadsheet-engine/dist/formulas/byte-string-fixtures.js",
      "dist/node_modules/@poe-code/spreadsheet-engine/dist/formulas/byte-string-fixtures.d.ts",
      "dist/node_modules/toolcraft-design/dist/explorer/render/test-fixtures.js",
      "dist/node_modules/toolcraft-design/dist/explorer/render/test-fixtures.d.ts",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/toolcraft-design/dist/terminal-markdown/testing/theme-render-fixture.js",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/toolcraft-design/dist/terminal-markdown/testing/theme-render-fixture.d.ts",
      "dist/node_modules/fengari/test/lvm.test.js",
      "dist/node_modules/pdf-lib/src/index.ts",
      "dist/node_modules/pdf-lib/src/api/PDFDocument.ts",
      "dist/node_modules/@modelcontextprotocol/sdk/dist/esm/examples/client/simpleClientCredentials.js",
      "dist/node_modules/@modelcontextprotocol/sdk/dist/cjs/examples/server/simpleSseServer.js",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/@modelcontextprotocol/sdk/dist/esm/examples/client/simpleClientCredentials.js",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/@modelcontextprotocol/sdk/dist/cjs/examples/server/simpleSseServer.js",
      "dist/node_modules/entities/src/decode.spec.ts",
      "dist/node_modules/entities/src/decode.ts",
      "dist/node_modules/htmlparser2/src/Parser.ts",
      "dist/node_modules/@noble/ciphers/src/aes.ts",
      "dist/node_modules/@noble/hashes/src/sha2.ts",
      "dist/node_modules/htmlparser2/src/Parser.spec.ts",
      "dist/node_modules/htmlparser2/src/__fixtures__/Documents/Basic.html",
      "dist/node_modules/htmlparser2/src/__snapshots__/Parser.events.spec.ts.snap",
      "dist/node_modules/path-browserify/test/test-path.js",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/path-browserify/test/test-path.js",
      "dist/node_modules/zod/src/v3/tests/string.test.ts",
      "dist/node_modules/zod/src/v3/benchmarks/string.ts",
      "dist/node_modules/zod/src/v4/classic/tests/string.test.ts",
      "dist/node_modules/zod/src/v4/core/tests/index.test.ts",
      "dist/node_modules/zod/src/v4/mini/tests/index.test.ts",
      "dist/node_modules/qs/test/parse.js",
      "dist/node_modules/fast-uri/test/parse.test.js",
      "dist/node_modules/fast-uri/.github/workflows/ci.yml",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/fast-uri/.github/FUNDING.yml",
      "dist/node_modules/fast-uri/benchmark/benchmark.js",
      "dist/node_modules/fast-uri/types/index.test-d.ts",
      "dist/node_modules/@poe-code/safe-js/dist/node_modules/fast-uri/types/index.test-d.ts",
      "dist/node_modules/@lezer/javascript/test/expression.txt",
      "dist/node_modules/@lezer/yaml/test/spec.txt",
      "dist/node_modules/@lezer/css/test/test-css.js",
      "dist/node_modules/@lezer/html/test/test-html.js",
      "dist/node_modules/@lezer/json/test/test-json.js",
      "dist/node_modules/object-inspect/test/inspect.js",
      "dist/node_modules/@bjorn3/browser_wasi_shim/dist/tsconfig.tsbuildinfo",
      "dist/node_modules/isexe/.npmignore",
      "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/ruby/gems/4.0.0/gems/minitest-6.0.0/test/minitest/test_minitest_assertions.rb",
    ];
    vol.reset();
    vol.fromJSON(Object.fromEntries([
      ...Object.entries(retained), ...omitted.map(filename => [filename, "development artifact"]),
    ].map(([filename, contents]) => [root + "/" + filename, contents])));

    removeDevelopmentArtifacts(root);
    removeDevelopmentArtifacts(root);

    for (const [filename, contents] of Object.entries(retained)) {
      expect(fs.readFileSync(root + "/" + filename, "utf8")).toBe(contents);
    }
    for (const filename of omitted) expect(fs.existsSync(root + "/" + filename)).toBe(false);
  });

  it("omits source build metadata and bundled private aliases while retaining the public package contract", () => {
    const retained = {
      name: "@poe-platform/safe-js", version: "1.0.15", type: "module",
      main: "./dist/index.js", types: "./dist/index.d.ts", bin: { safejs: "./dist/cli.js" },
      exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
      imports: { "#platform": "./dist/platform.js" }, sideEffects: ["./dist/register.js"],
      files: ["dist"], engines: { node: ">=22" }, license: "MIT",
      repository: { type: "git", url: "https://github.com/poe-platform/poe-code.git" },
      gitHead: "0123456789abcdef0123456789abcdef01234567",
      publishConfig: { registry: "https://registry.npmjs.org", access: "public" },
      peerDependencies: { yaml: "2.9.0" }, peerDependenciesMeta: { yaml: { optional: true } }
    };
    const manifest = {
      ...retained,
      poeCode: { scriptTests: ["scripts/build.test.ts"] },
      scripts: { build: "tsc", test: "vitest run" },
      devDependencies: { typescript: "6.0.2" },
      dependencies: {
        "@poe-code/xml-ast": "npm:@poe-platform/xml-ast@0.0.1",
        saxes: "6.0.0",
        "@poe-platform/safe-fs": "1.0.15"
      },
      bundleDependencies: ["@poe-code/xml-ast", "saxes"]
    };
    const original = structuredClone(manifest);
    const result = publicBundledManifest(manifest);
    expect(result).toEqual({ ...retained, dependencies: { "@poe-platform/safe-fs": "1.0.15" } });
    expect(manifest).toEqual(original);
  });

  it("also removes bundled optional requests while preserving public peers", () => {
    const manifest = {
      dependencies: { public: "1.0.0" },
      optionalDependencies: { internal: "npm:@poe-platform/internal@0.0.1" },
      bundledDependencies: ["internal"],
      peerDependencies: { yaml: "2.9.0" },
      peerDependenciesMeta: { yaml: { optional: true } }
    };
    expect(publicBundledManifest(manifest)).toEqual({
      dependencies: manifest.dependencies,
      optionalDependencies: {},
      peerDependencies: manifest.peerDependencies,
      peerDependenciesMeta: manifest.peerDependenciesMeta
    });
  });

  it("keeps ordinary unbundled npm dependencies intact", () => {
    const manifest = { dependencies: { saxes: "6.0.0" } };
    expect(publicBundledManifest(manifest)).toEqual(manifest);
  });
});
