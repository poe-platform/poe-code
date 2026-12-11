import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

test("safe-bash-command-mktemp uses bounded Web Crypto without native or insecure fallbacks", async () => {
  const source = await readFile(new URL("./command.ts", import.meta.url), "utf8");
  const syntax = ts.createSourceFile("command.ts", source, ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  const calls: string[] = [];
  const alphabetIndices: ts.Expression[] = [];
  function inspect(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      const regexExec = ts.isPropertyAccessExpression(expression) && ts.isRegularExpressionLiteral(expression.expression) && expression.name.text === "exec";
      if (!regexExec) calls.push(expression.getText());
    }
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "alphabet") alphabetIndices.push(node.argumentExpression);
    ts.forEachChild(node, inspect);
  }
  inspect(syntax);
  assert.ok(!calls.some(call => ["random", "eval", "Function", "exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork", "require", "createRequire", "getBuiltinModule"].includes(call.split(".").at(-1)!)));
  assert.ok(!imports.some(specifier => specifier.startsWith("node:") || specifier.includes("child_process") || ["fs", "fs/promises", "crypto"].includes(specifier)));
  assert.ok(imports.includes("safe-bash-metadata-engine/random"));
  assert.equal(alphabetIndices.length, 1);
  const index = alphabetIndices[0]!;
  assert.ok(ts.isCallExpression(index));
  assert.equal(index.expression.getText(), "randomInteger");
  assert.deepEqual(index.arguments.map(argument => argument.getText()), ["alphabet.length"]);
});
