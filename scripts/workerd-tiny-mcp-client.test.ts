import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { portableEntries } from "./workerd-package.fixture.js";
portableEntries(["tiny-mcp-client"], []);

it.each(["index", "index.browser"])("ships %s protocol types without a server dependency", entry => {
  const filename = new URL(`../packages/tiny-mcp-client/dist/${entry}.d.ts`, import.meta.url);
  const source = ts.createSourceFile(filename.pathname, readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  const visit = (node: ts.Node) => {
    const literal = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
    if (literal && ts.isStringLiteral(literal)) imports.push(literal.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(imports.filter(specifier => specifier === "tiny-stdio-mcp-server" || specifier.startsWith("tiny-stdio-mcp-server/"))).toEqual([]);
  const manifest = JSON.parse(readFileSync(new URL("../packages/tiny-mcp-client/package.json", import.meta.url), "utf8"));
  expect(imports.filter(specifier => !specifier.startsWith("node:") && !Object.keys(manifest.dependencies)
    .some(name => specifier === name || specifier.startsWith(name + "/")))).toEqual([]);
});
