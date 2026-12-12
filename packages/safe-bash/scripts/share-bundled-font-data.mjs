import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

// Keep the existing tables and glyph maps independent; only their immutable
// encoded strings are shared with the already shipped canonical font module.
export function shareBundledFontData(packageDir) {
  const modules = path.join(packageDir, "dist/node_modules");
  const canonical = path.join(modules, "@poe-code/pdf-ast/dist/fonts/cjk-font-data.js");
  if (!fs.existsSync(canonical)) return;
  const fontSource = ts.createSourceFile(canonical, fs.readFileSync(canonical, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  assert.equal(fontSource.parseDiagnostics.length, 0, "Invalid canonical font module");
  const strings = new Map();
  for (const statement of fontSource.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(fontSource) !== "CJK_FONT_BLOCKS" || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) continue;
      for (const property of declaration.initializer.properties) {
        if (!ts.isPropertyAssignment(property) || !ts.isArrayLiteralExpression(property.initializer)
          || !ts.isStringLiteralLike(property.initializer.elements[1])
          || !(ts.isStringLiteral(property.name) || ts.isNumericLiteral(property.name))) continue;
        strings.set(property.initializer.elements[1].text, property.name.text);
      }
    }
  }
  assert.ok(strings.size, "Missing canonical CJK font strings");
  for (const owner of ["@poe-code/pdf-ast", "safe-bash-command-ffmpeg", "safe-bash-command-audio", "safe-bash-command-ffprobe",
    "safe-bash-graphviz-engine", "safe-bash-command-dot", "safe-bash-command-neato", "safe-bash-command-svgo"]) {
    const filename = path.join(modules, owner, "dist/index.js");
    if (!fs.existsSync(filename)) continue;
    const text = fs.readFileSync(filename, "utf8");
    const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    assert.equal(source.parseDiagnostics.length, 0, "Invalid bundled font consumer: " + owner);
    const pending = [source], edits = [];
    let aliasUsed = false;
    while (pending.length) {
      const node = pending.pop();
      if (ts.isIdentifier(node) && node.text === "__sharedCjkFontBlocks") aliasUsed = true;
      if (ts.isStringLiteralLike(node) && strings.has(node.text)) {
        const row = node.parent, property = row.parent;
        if (ts.isArrayLiteralExpression(row) && row.elements[1] === node
          && ts.isPropertyAssignment(property) && ts.isObjectLiteralExpression(property.parent)) {
          let allowed = true, functionDepth = 0;
          for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
            if (!ts.isFunctionLike(ancestor)) continue;
            const call = ancestor.parent?.parent;
            // esbuild's module initializer runs locally; other functions may be
            // serialized into workers and must retain their original source.
            if (++functionDepth > 1 || !ts.isMethodDeclaration(ancestor) || !ts.isObjectLiteralExpression(ancestor.parent)
              || !call || !ts.isCallExpression(call) || call.expression.getText(source) !== "__esm"
              || !ts.isVariableDeclaration(call.parent)) allowed = false;
          }
          if (allowed) edits.push({ start: node.getStart(source), end: node.end,
            replacement: `__sharedCjkFontBlocks[${JSON.stringify(strings.get(node.text))}][1]` });
        }
      }
      // Ancestors are linked before their descendants, avoiding a separate parent-fixup traversal.
      ts.forEachChild(node, child => { child.parent = node; pending.push(child); });
    }
    if (!edits.length) continue;
    assert.ok(!aliasUsed, "CJK font import alias is already in use: " + owner);
    const chunks = [];
    let previous = 0;
    for (const edit of edits.sort((a, b) => a.start - b.start)) {
      chunks.push(text.slice(previous, edit.start), edit.replacement);
      previous = edit.end;
    }
    chunks.push(text.slice(previous));
    const output = chunks.join("");
    let relative = path.relative(path.dirname(filename), canonical).split(path.sep).join("/");
    if (!relative.startsWith(".")) relative = "./" + relative;
    fs.writeFileSync(filename, `import { CJK_FONT_BLOCKS as __sharedCjkFontBlocks } from ${JSON.stringify(relative)};\n` + output);
  }
}
