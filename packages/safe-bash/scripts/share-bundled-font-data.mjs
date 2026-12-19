import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export function shareBundledPrintFontData(packageDir) {
  const directory = path.join(packageDir, "dist/node_modules/safe-bash-command-ssconvert/dist");
  const canonical = path.join(directory, "rendering/print/default-font-data.js");
  if (!fs.existsSync(canonical) || !fs.existsSync(path.join(directory, "chunks"))) return;
  const source = ts.createSourceFile(canonical, fs.readFileSync(canonical, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  assert.equal(source.parseDiagnostics.length, 0, "Invalid spreadsheet font module");
  const strings = new Map();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(source) !== "defaultFontData" || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) continue;
      for (const family of declaration.initializer.properties) {
        if (!ts.isPropertyAssignment(family) || !ts.isObjectLiteralExpression(family.initializer)) continue;
        for (const face of family.initializer.properties) {
          if (!ts.isPropertyAssignment(face) || !ts.isObjectLiteralExpression(face.initializer)) continue;
          for (const field of face.initializer.properties) {
            if (!ts.isPropertyAssignment(field) || field.name.getText(source) !== "zip" || !ts.isStringLiteral(field.initializer)) continue;
            strings.set(field.initializer.text, `[${JSON.stringify(family.name.text)}][${JSON.stringify(face.name.text)}].zip`);
          }
        }
      }
    }
  }
  for (const name of fs.readdirSync(path.join(directory, "chunks"))) {
    if (!name.startsWith("default-font-data-") || !name.endsWith(".js")) continue;
    const filename = path.join(directory, "chunks", name), text = fs.readFileSync(filename, "utf8");
    const chunk = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    assert.equal(chunk.parseDiagnostics.length, 0, "Invalid spreadsheet font chunk");
    const pending = [chunk], edits = [];
    while (pending.length) {
      const node = pending.pop();
      if (ts.isStringLiteral(node) && strings.has(node.text)) edits.push({ start: node.getStart(chunk), end: node.end, value: "__sharedPrintFonts" + strings.get(node.text) });
      ts.forEachChild(node, child => { pending.push(child); });
    }
    if (!edits.length) continue;
    let output = text;
    // Edits affect literal payloads only; each chunk retains its own font table.
    for (const edit of edits.sort((a, b) => b.start - a.start)) output = output.slice(0, edit.start) + edit.value + output.slice(edit.end);
    fs.writeFileSync(filename, 'import { defaultFontData as __sharedPrintFonts } from "../rendering/print/default-font-data.js";\n' + output);
  }
}

// Keep the existing tables and glyph maps independent; only their immutable
// encoded strings are shared with the already shipped canonical font module.
// PDF fallback constructs its table on demand; Bun also defers loading the data.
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
    const pending = [source], edits = [], tables = new Set();
    const lazyPdf = owner === "@poe-code/pdf-ast";
    let aliasUsed = false;
    while (pending.length) {
      const node = pending.pop();
      if (ts.isIdentifier(node) && ["__sharedCjkFontBlocks", "__loadPdfCjkBlocks", "__cachedPdfCjkBlocks"].includes(node.text)) aliasUsed = true;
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
          if (allowed) {
            tables.add(property.parent);
            edits.push({ start: node.getStart(source), end: node.end,
              replacement: `__sharedCjkFontBlocks[${JSON.stringify(strings.get(node.text))}][1]` });
          }
        }
      }
      // Ancestors are linked before their descendants, avoiding a separate parent-fixup traversal.
      ts.forEachChild(node, child => { child.parent = node; pending.push(child); });
    }
    if (!edits.length) continue;
    assert.ok(!aliasUsed, "CJK font import alias is already in use: " + owner);
    if (lazyPdf) {
      assert.equal(tables.size, 1, "Expected one PDF standard-font CJK table");
      const [table] = tables;
      const parent = table.parent;
      const binding = ts.isVariableDeclaration(parent) ? parent.name
        : ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ? parent.left : undefined;
      assert.ok(binding && ts.isIdentifier(binding), "Expected a bound PDF CJK table");
      // Resolve the binding, not a minified name: worker-local copies can use
      // the same identifier and must keep their self-contained source.
      const options = { allowJs: true, noLib: true, noResolve: true };
      const program = ts.createProgram([filename], options, {
        ...ts.createCompilerHost(options),
        getSourceFile: file => file === filename ? source : undefined
      });
      const checker = program.getTypeChecker(), symbol = checker.getSymbolAtLocation(binding);
      assert.ok(symbol, "Missing PDF CJK table binding");
      const references = [source];
      while (references.length) {
        const node = references.pop();
        if (ts.isIdentifier(node) && node !== binding && checker.getSymbolAtLocation(node) === symbol) {
          if (!(ts.isVariableDeclaration(node.parent) && node.parent.name === node)) {
            assert.ok(ts.isElementAccessExpression(node.parent) && node.parent.expression === node,
              "Unexpected PDF CJK table use");
            edits.push({ start: node.end, end: node.end, replacement: "()" });
          }
        }
        ts.forEachChild(node, child => { references.push(child); });
      }
      edits.push({ start: table.getStart(source), end: table.getStart(source),
        replacement: "() => { if (__cachedPdfCjkBlocks) return __cachedPdfCjkBlocks; const __sharedCjkFontBlocks = __loadPdfCjkBlocks(); return __cachedPdfCjkBlocks = " },
      { start: table.end, end: table.end, replacement: "; }" });
      const manifestPath = path.join(modules, owner, "package.json");
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      assert.ok(!manifest.imports?.["#pdf-cjk-blocks"], "PDF CJK loader import is already in use");
      manifest.imports = { ...manifest.imports, "#pdf-cjk-blocks": {
        bun: "./dist/cjk-blocks.bun.js", default: "./dist/cjk-blocks.js"
      } };
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
      fs.writeFileSync(path.join(path.dirname(filename), "cjk-blocks.bun.js"),
        'export function getCjkFontBlocks() { return require("./fonts/cjk-font-data.js").CJK_FONT_BLOCKS; }\n');
      fs.writeFileSync(path.join(path.dirname(filename), "cjk-blocks.js"),
        'import { CJK_FONT_BLOCKS } from "./fonts/cjk-font-data.js";\nexport function getCjkFontBlocks() { return CJK_FONT_BLOCKS; }\n');
    }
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
    const prefix = lazyPdf
      ? 'import { getCjkFontBlocks as __loadPdfCjkBlocks } from "#pdf-cjk-blocks";\nlet __cachedPdfCjkBlocks;\n'
      : `import { CJK_FONT_BLOCKS as __sharedCjkFontBlocks } from ${JSON.stringify(relative)};\n`;
    fs.writeFileSync(filename, prefix + output);
  }
}
