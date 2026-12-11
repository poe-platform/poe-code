import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function publicPackageExports(directory, source, companions) {
  const exports = structuredClone(source.exports);
  const files = new Map();
  const add = (route, specifier, target) => {
    const filename = "./dist/public/" + route.slice(2);
    const contents = `export * from ${JSON.stringify(specifier)};\n`;
    const conditions = (value, types = false) => {
      if (value === null) return null;
      if (typeof value === "object") return Object.fromEntries(Object.entries(value)
        .filter(([key]) => key !== "poe-code-source")
        .map(([key, value]) => [key, conditions(value, types || key === "types")]));
      const output = filename + (types ? ".d.ts" : ".js");
      files.set(output, contents);
      return output;
    };
    exports[route] = conditions(target);
  };
  for (const [name, companion] of companions) {
    for (const [route, entry] of Object.entries(companion.poeCode?.safeLibraryExports?.[directory] ?? {})) {
      if (Object.hasOwn(exports, route)) continue;
      assert.ok(route.startsWith("./") && !route.split("/").includes("..") && !route.includes("*"), "Invalid public companion route");
      const target = companion.exports?.[entry];
      assert.ok(target?.types && target?.import, "Missing published companion export: " + name + entry);
      add(route, name + (entry === "." ? "" : entry.slice(1)), target);
    }
  }
  if (directory === "safe-js") {
    for (const suffix of ["", "/core", "/node"]) add("./fs" + suffix, "@poe-platform/safe-fs" + suffix,
      { types: true, ...(suffix === "/node" ? { browser: null } : {}), import: true });
  }
  if (directory === "safe-fs") {
    // Preserve the established npm conditions from package-safe.mjs.
    for (const route of [".", "./contracts"]) {
      const entry = exports[route];
      const types = entry.types?.default ?? entry.types;
      const portableTypes = route === "./contracts" ? types : "./dist/core.d.ts";
      exports[route] = {
        types: { workerd: portableTypes, browser: portableTypes, default: types },
        workerd: "./dist/core.js", browser: "./dist/core.js", import: entry.import
      };
    }
    exports["./node"] = {
      types: { browser: "./dist/node-unavailable.d.ts", default: "./dist/node-host.d.ts" },
      browser: null, import: "./dist/node-host.js"
    };
    const real = exports["./fs/real"];
    exports["./fs/real"] = {
      types: { workerd: real.types, browser: "./dist/node-unavailable.d.ts", default: real.types },
      workerd: real.import, browser: null, import: real.import
    };
  }
  return { exports, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory] = process.argv.slice(2);
  assert.ok(["safe-fs", "safe-js", "safe-bash"].includes(directory));
  const root = path.resolve("packages", directory);
  const filename = path.join(root, "package.json");
  const manifest = JSON.parse(fs.readFileSync(filename, "utf8"));
  const companions = new Map();
  for (const name of Object.keys({ ...manifest.devDependencies, ...manifest.dependencies })) {
    const local = path.join(root, "node_modules", name, "package.json");
    const installed = fs.existsSync(local) ? local : path.resolve("node_modules", name, "package.json");
    if (!fs.existsSync(installed)) continue;
    const companion = JSON.parse(fs.readFileSync(installed, "utf8"));
    companions.set(name, companion);
    if (!companion.poeCode?.safeLibraryExports?.[directory]) continue;
    for (const [peer, range] of Object.entries(companion.peerDependencies ?? {})) {
      if (peer === manifest.name) continue;
      assert.equal(companion.peerDependenciesMeta?.[peer]?.optional, true, "Companion provider must be an optional peer: " + peer);
      manifest.peerDependencies ??= {};
      manifest.peerDependenciesMeta ??= {};
      assert.ok(!manifest.peerDependencies[peer] || manifest.peerDependencies[peer] === range, "Conflicting companion peer: " + peer);
      manifest.peerDependencies[peer] = range;
      manifest.peerDependenciesMeta[peer] = { optional: true };
    }
  }
  const result = publicPackageExports(directory, manifest, companions);
  for (const [filename, contents] of result.files) {
    const output = path.join(root, filename);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, contents);
  }
  manifest.exports = result.exports;
  fs.writeFileSync(filename, JSON.stringify(manifest, null, 2) + "\n");
  execFileSync(process.execPath, ["scripts/isolated-package.mjs", "pack", directory], { stdio: "inherit" });
  const { materializeBundledDependencies, canonicalizeBundledFilesystem } = await import("../packages/safe-bash/scripts/pack-dependencies.mjs");
  if (directory !== "safe-bash") {
    const bundled = materializeBundledDependencies(directory);
    if (directory === "safe-js") await canonicalizeBundledFilesystem(directory,
      new Map([["@poe-code/safe-fs", { directory: "safe-fs", manifest: { name: "@poe-code/safe-fs" } }]]), bundled);
  }
  const published = JSON.parse(fs.readFileSync(filename, "utf8"));
  published.publishConfig = { registry: "https://registry.npmjs.org", access: "public" };
  published.bundleDependencies = Object.keys(published.dependencies ?? {}).filter(name => name !== "@poe-platform/safe-fs");
  for (const name of published.bundleDependencies) delete published.devDependencies?.[name];
  const publishedConditions = value => value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "poe-code-source")
      .map(([key, value]) => [key, publishedConditions(value)])) : value;
  published.exports = publishedConditions(published.exports);
  fs.writeFileSync(filename, JSON.stringify(published, null, 2) + "\n");
}
