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

// Both JavaScript entrypoints and their types must work without private auth packages.
it.each(["index.js", "index.browser.js", "index.d.ts", "index.browser.d.ts"])("bundles auth helpers in %s", entry => {
  const filename = new URL(`../packages/tiny-mcp-client/dist/${entry}`, import.meta.url);
  const source = ts.createSourceFile(filename.pathname, readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  const visit = (node: ts.Node) => {
    const literal = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
      : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === "require") ? node.arguments[0] : undefined;
    if (literal && ts.isStringLiteral(literal)) imports.push(literal.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(imports.filter(specifier => ["mcp-oauth", "auth-store"].some(name => specifier === name || specifier.startsWith(name + "/")))).toEqual([]);
});

it("includes bundled third-party license notices", () => {
  for (const [file, author] of [["LICENSE.jose", "Filip Skokan"], ["LICENSE.noble-hashes", "Paul Miller"]]) {
    expect(readFileSync(new URL(`../packages/tiny-mcp-client/dist/${file}`, import.meta.url), "utf8")).toContain(author);
  }
});
