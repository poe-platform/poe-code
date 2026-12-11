import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  // These published dependencies include a test bundle and a static linker
  // library. Neither is used by their runtime or public exports.
  for (const filename of [
    "dist/node_modules/safe-bash-command-ssconvert/dist/testing",
    "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/libruby-static.a",
  ]) fs.rmSync(path.join(directory, filename), { recursive: true, force: true });
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const filename = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(filename);
      else if (entry.isFile() && [".js.map", ".mjs.map", ".cjs.map", ".d.ts.map", ".d.mts.map", ".d.cts.map"]
        .some(suffix => entry.name.endsWith(suffix))) fs.rmSync(filename);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const recordFile = path.resolve(process.argv[2]);
  const records = JSON.parse(fs.readFileSync(recordFile, "utf8"));
  assert.equal(records.length, 1, "Expected one npm archive");
  const archive = path.join(path.dirname(recordFile), records[0].filename);
  const staging = fs.mkdtempSync(path.join(path.dirname(recordFile), "finalize-"));
  try {
    execFileSync("tar", ["-xzf", archive, "-C", staging]);
    const filename = path.join(staging, "package/package.json");
    const manifest = JSON.parse(fs.readFileSync(filename, "utf8"));
    for (const name of manifest.bundleDependencies ?? manifest.bundledDependencies ?? []) {
      assert.ok(fs.statSync(path.join(staging, "package/node_modules", name, "package.json")).isFile(),
        "Missing bundled runtime dependency: " + name);
    }
    // npm pack needs dependency entries to include the files. Once packed, those
    // entries make Bun resolve private aliases even though their bytes are bundled.
    fs.writeFileSync(filename, JSON.stringify(publicBundledManifest(manifest), null, 2) + "\n");
    // Runtime and declaration entrypoints live in dist. Keep their dependency
    // tree there so npm cannot prune it as undeclared package dependencies.
    const modules = path.join(staging, "package/node_modules");
    if (fs.existsSync(modules)) {
      const destination = path.join(staging, "package/dist/node_modules");
      assert.ok(!fs.existsSync(destination), "Bundled runtime destination already exists");
      fs.renameSync(modules, destination);
    }
    removeDevelopmentArtifacts(path.join(staging, "package"));
    execFileSync("tar", ["-czf", archive, "-C", staging, "package"]);
    const bytes = fs.readFileSync(archive);
    records[0].size = bytes.length;
    records[0].integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    fs.writeFileSync(recordFile, JSON.stringify(records));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
