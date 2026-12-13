import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it.each(["index", "cli"])("the published %s entry imports only declared public dependencies", entry => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const source = readFileSync(new URL(`../dist/${entry}.js`, import.meta.url), "utf8");
  const parsed = ts.createSourceFile(`${entry}.js`, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  for (const statement of parsed.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier.startsWith(".") || specifier.startsWith("node:")) continue;
    const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
    expect(manifest.dependencies, `Undeclared runtime import ${specifier}`).toHaveProperty(name);
  }
});
