import assert from "node:assert/strict";
import ts from "typescript";
import { selectConditionalTarget } from "./package-export-target.mjs";
import { canonicalFsRoutes, publicFsSpecifier } from "../packages/package-lint/dist/bundle-policy.js";

function typeTargets(value) {
  if (typeof value === "string") return value.endsWith(".d.ts") ? [value] : [];
  return value && typeof value === "object" ? Object.values(value).flatMap(typeTargets) : [];
}

function capture(pattern, value) {
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === value ? "" : undefined;
  assert.equal(parts.length, 2, "Export patterns must contain one wildcard");
  return value.startsWith(parts[0]) && value.endsWith(parts[1])
    ? value.slice(parts[0].length, value.length - parts[1].length) : undefined;
}

/** Root exports keep their public paths, while implementations stay installed. */
export function publishedExportFiles(manifest, dependencies) {
  const files = new Map();
  const add = (filename, contents) => {
    assert.ok(filename.startsWith("./dist/") && !filename.split("/").includes(".."), "Forwarder must remain below root dist");
    filename = filename.slice(2);
    assert.ok(!filename.includes("*"), "Unexpanded forwarder path");
    assert.ok(!files.has(filename) || files.get(filename) === contents, "Conflicting published export: " + filename);
    files.set(filename, contents);
  };
  for (const target of Object.values(manifest.exports ?? {})) {
    for (const condition of ["node", "workerd", "browser", "worker"]) {
      const conditions = new Set([condition, "import", "default"]);
      const declaration = selectConditionalTarget(target?.types, conditions);
      if (typeof declaration !== "string" || !declaration.startsWith("./dist/types/")) continue;
      const [directory, ...parts] = declaration.slice("./dist/types/".length).split("/");
      const owner = dependencies.find(dependency => dependency.dir === directory);
      if (!owner) continue;
      const runtime = selectConditionalTarget(target, conditions);
      if (parts.join("/") === "node-unavailable.d.ts") { add(declaration, "export {};\n"); continue; }
      const published = "./dist/" + parts.join("/");
      const canonical = canonicalFsRoutes.find(route => "./" + route.types.node === declaration);
      const candidates = declaration.includes("*")
        ? [...new Set(Object.values(owner.pkg.exports ?? {}).flatMap(entry => typeTargets(entry?.types)).flatMap(pattern => pattern.includes("*")
          ? (owner.files ?? []).filter(filename => capture(pattern, filename) !== undefined) : [pattern]))].filter(candidate => !candidate.includes("*") && capture(published, candidate) !== undefined)
        : [published];
      assert.ok(candidates.length, "Unexported published declaration: " + declaration);
      for (const candidate of candidates) {
        let specifier = canonical ? publicFsSpecifier(canonical.specifier) : undefined;
        for (const [route, entry] of Object.entries(owner.pkg.exports ?? {})) {
          if (specifier) break;
          for (const types of [selectConditionalTarget(entry?.types, new Set(["node", "import", "default"]))].filter(value => typeof value === "string")) {
            const captured = capture(types, candidate);
            if (captured !== undefined) {
              specifier = owner.name + (route === "." ? "" : route.slice(1).replace("*", captured));
              break;
            }
          }
        }
        assert.ok(specifier, "Unexported published declaration: " + owner.name + " " + candidate);
        const wildcard = capture(published, candidate);
        const source = ts.createSourceFile(candidate, owner.declarations?.[candidate] ?? "", ts.ScriptTarget.Latest, true);
        const hasDefault = source.statements.some(statement => ts.isExportAssignment(statement) && !statement.isExportEquals
          || ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)
            && statement.exportClause.elements.some(element => element.name.text === "default")
          || statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
            && statement.modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword));
        const contents = `export * from ${JSON.stringify(specifier)};\n`
          + (hasDefault ? `export { default } from ${JSON.stringify(specifier)};\n` : "");
        add(declaration.replace("*", wildcard), contents);
        // Canonical FS runtime files are owned by resolveCanonicalFsBuilds and
        // validated against their esbuild metadata; never overwrite them here.
        if (typeof runtime === "string" && !canonicalFsRoutes.some(route => Object.values(route.runtime).includes(runtime.slice(2))))
          add(runtime.replace("*", wildcard), contents);
      }
    }
  }
  return files;
}
