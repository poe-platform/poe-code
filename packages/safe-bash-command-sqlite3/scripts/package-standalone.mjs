import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rewriteModuleSpecifiers } from "../../../scripts/module-specifiers.mjs";

export function prepareStandalonePackage(source, destination, revision) {
  assert.ok(revision, "A source revision is required");
  const original = JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8"));
  const manifest = {
    name: "@poe-platform/safe-bash-command-sqlite3",
    version: original.version,
    license: original.license,
    type: original.type,
    main: original.main,
    types: original.types,
    exports: original.exports,
    files: ["dist", "LICENSE"],
    gitHead: revision,
    repository: { type: "git", url: "git+https://github.com/poe-platform/poe-code.git", directory: "packages/safe-bash-command-sqlite3" },
    peerDependencies: { "@poe-platform/safe-bash": ">=1.0.157 <2", "@poe-platform/safe-fs": ">=1.0.157 <2" }
  };
  fs.mkdirSync(path.join(destination, "dist"), { recursive: true });
  for (const entry of fs.readdirSync(path.join(source, "dist"), { withFileTypes: true })) {
    // The retained engine is JavaScript; JSON files in dist are recorded test cases.
    if (!entry.isFile() || !(entry.name.endsWith(".js") || entry.name.endsWith(".d.ts"))) continue;
    const contents = fs.readFileSync(path.join(source, "dist", entry.name), "utf8");
    const rewritten = rewriteModuleSpecifiers(entry.name, contents, specifier => {
      for (const [internal, external] of [
        ["safe-bash-contracts", "@poe-platform/safe-bash/contracts"],
        ["@poe-code/safe-fs", "@poe-platform/safe-fs"]
      ]) {
        if (specifier === internal || specifier.startsWith(internal + "/")) return external + specifier.slice(internal.length);
      }
      assert.ok(specifier.startsWith("."), "Unexpected standalone runtime dependency: " + specifier);
      return specifier;
    });
    fs.writeFileSync(path.join(destination, "dist", entry.name), rewritten);
  }
  for (const filename of ["README.md", "LICENSE"]) fs.copyFileSync(path.join(source, filename), path.join(destination, filename));
  fs.writeFileSync(path.join(destination, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [destination, revision] = process.argv.slice(2);
  assert.ok(destination, "Expected an output directory and source revision");
  prepareStandalonePackage(fileURLToPath(new URL("../", import.meta.url)), destination, revision);
}
