import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { transform, version as esbuildVersion } from 'esbuild';

// Explicit maintenance tool. Normal builds copy authenticated committed artifacts.
const directory = dirname(fileURLToPath(import.meta.url));
const [sourceRoot, zig, wasm2js] = process.argv.slice(2);
if (!sourceRoot || !zig || !wasm2js || process.argv.length !== 5) {
  throw new Error('Usage: node build.mjs PINNED_SOURCE_CHECKOUT ZIG WASM2JS');
}
const manifest = JSON.parse(await readFile(join(directory, 'sources.json'), 'utf8'));
if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8' }).trim() !== manifest.upstream.commit) throw new Error('Source revision mismatch');
if (execFileSync(zig, ['version'], { encoding: 'utf8' }).trim() !== manifest.tools.zig) throw new Error('Zig version mismatch');
const binaryenVersion = execFileSync(process.execPath, [wasm2js, '--version'], { encoding: 'utf8' }).trim();
if (binaryenVersion !== 'wasm2js version 132 (version_132)') throw new Error('Binaryen version mismatch');
if (esbuildVersion !== manifest.tools.esbuild || ts.version !== manifest.tools.typescript) throw new Error('JavaScript build tool version mismatch');
await mkdir(join(directory, '../../../../out'), { recursive: true });
const temporary = await mkdtemp(join(directory, '../../../../out/safe-bash-codecs-'));
const artifacts = [];
try {
  for (const [name, codec] of Object.entries(manifest.codecs)) {
    let root = join(sourceRoot, 'third_party', name);
    if (codec.archive) {
      const response = await fetch(codec.archive.url);
      if (!response.ok) throw new Error('Codec source download failed: ' + name);
      const archive = Buffer.from(await response.arrayBuffer());
      if (createHash('sha256').update(archive).digest('hex') !== codec.archive.sha256) throw new Error('Codec archive mismatch: ' + name);
      const archivePath = join(temporary, name + '.tar.gz');
      await writeFile(archivePath, archive);
      root = join(temporary, name);
      await mkdir(root);
      execFileSync('tar', ['-xzf', archivePath, '--strip-components=1', '-C', root]);
    }
    const files = [];
    async function visit(relative) {
      for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
        const path = relative ? relative + '/' + entry.name : entry.name;
        if (entry.isDirectory()) await visit(path);
        else if (entry.isFile()) files.push(path);
        else throw new Error('Nonregular codec source');
      }
    }
    if (codec.tree_sha256) await visit('');
    const hash = createHash('sha256');
    for (const file of files.sort()) hash.update(file).update(await readFile(join(root, file)));
    if (codec.tree_sha256 && hash.digest('hex') !== codec.tree_sha256) throw new Error('Codec source tree mismatch: ' + name);
    const wasm = join(temporary, name + '.wasm');
    const js = join(temporary, name + '.mjs');
    const exports = ['create', 'destroy', 'step', 'consumed', 'produced', 'input', 'output', 'used', 'peak'];
    if (name === 'xz') exports.push('xz_info', 'create_lzma', 'xz_adjusted_dictionary', 'create_filters', 'index_memusage', 'validate_filters', 'xz_block', 'xz_filters');
    if (name === 'zstd') exports.push('zstd_config', 'zstd_alloc', 'zstd_free', 'zstd_dictionary', 'zstd_train', 'zstd_memory', 'zstd_parameter');
    execFileSync(zig, ['cc', '-target', 'wasm32-wasi', '-mexec-model=reactor', '-O2', '-fno-sanitize=all', '-Wl,-z,stack-size=1048576', ...exports.map(value => '-Wl,--export=bridge_' + value), '-D' + ({ xz: 'XZ', zstd: 'ZS' })[name], ...codec.defines.map(value => '-D' + value), ...codec.include_dirs.map(value => '-I' + join(root, value)), join(directory, 'bridge.c'), ...codec.sources.map(value => join(root, value)), '-o', wasm], { stdio: 'inherit' });
    execFileSync(process.execPath, [wasm2js, wasm, '-O2', '-o', js], { stdio: 'inherit' });
    const source = await readFile(js, 'utf8');
    const tree = ts.createSourceFile(js, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const edits = [];
    for (const statement of tree.statements) {
      if (ts.isImportDeclaration(statement) || statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) edits.push([statement.getFullStart(), statement.end, '']);
    }
    let growthFunctions = 0;
    function inspect(node) {
      if (ts.isFunctionDeclaration(node) && node.name?.text === '__wasm_memory_grow') {
        const branch = node.body.statements.find(ts.isIfStatement);
        if (!branch || branch.elseStatement) throw new Error('Unexpected Binaryen memory growth shape');
        // Binaryen 132 omits the WASM grow failure return. Keep the address-space maximum,
        // and return -1 so the native allocator cannot mistake refusal for success.
        edits.push([branch.thenStatement.end, branch.thenStatement.end, ' else { return -1; }']);
        if (name === 'xz' || name === 'zstd') {
          const fail = () => { throw new Error('Unexpected Binaryen memory shape'); };
          const allocation = expression => ts.isNewExpression(expression) && ts.isIdentifier(expression.expression)
            && expression.expression.text === 'ArrayBuffer' && expression.arguments?.length === 1;
          const declarations = node.parent.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]);
          const buffers = declarations.filter(declaration => declaration.initializer && allocation(declaration.initializer));
          if (buffers.length !== 1 || !ts.isIdentifier(buffers[0].name)) fail();
          const buffer = buffers[0];
          const length = buffer.initializer.arguments[0];
          if (!ts.isNumericLiteral(length) || Number(length.text) <= 0 || Number(length.text) % 65536) fail();
          const views = declarations.filter(declaration => declaration.initializer && ts.isNewExpression(declaration.initializer)
            && declaration.initializer.arguments?.length === 1 && declaration.initializer.arguments[0].getText(tree) === buffer.name.text);
          if (views.length !== 8 || new Set(views.map(view => view.initializer.expression.getText(tree))).size !== 8) fail();
          if (!ts.isBlock(branch.thenStatement) || node.parameters.length !== 1 || !ts.isIdentifier(node.parameters[0].name)) fail();
          const [allocate, copyView, copy, ...refresh] = branch.thenStatement.statements;
          const grown = ts.isVariableStatement(allocate) && allocate.declarationList.declarations.length === 1 && allocate.declarationList.declarations[0];
          const copying = ts.isVariableStatement(copyView) && copyView.declarationList.declarations.length === 1 && copyView.declarationList.declarations[0];
          if (!grown || !ts.isIdentifier(grown.name) || !grown.initializer || !allocation(grown.initializer)
            || !copying || !ts.isIdentifier(copying.name) || !copying.initializer || !ts.isNewExpression(copying.initializer)
            || copying.initializer.expression.getText(tree) !== 'Int8Array' || copying.initializer.arguments?.length !== 1
            || copying.initializer.arguments[0].getText(tree) !== grown.name.text
            || !ts.isExpressionStatement(copy) || !ts.isCallExpression(copy.expression)
            || copy.expression.expression.getText(tree) !== copying.name.text + '.set' || copy.expression.arguments.length !== 1) fail();
          const signedBytes = views.find(view => view.initializer.expression.getText(tree) === 'Int8Array');
          if (!signedBytes || copy.expression.arguments[0].getText(tree) !== signedBytes.name.getText(tree)) fail();
          // Leave Binaryen's complete refresh sequence intact, including outer aliases
          // used by memory.fill/copy. Refuse output that no longer refreshes each view.
          const assignments = refresh.map(statement => ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)
            && statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && statement.expression);
          if (assignments.some(assignment => !assignment)) fail();
          for (const view of views) {
            const matches = assignments.filter(assignment => assignment.left.getText(tree) === view.name.getText(tree));
            if (matches.length !== 1 || !ts.isNewExpression(matches[0].right)
              || matches[0].right.expression.getText(tree) !== view.initializer.expression.getText(tree)
              || matches[0].right.arguments?.length !== 1 || matches[0].right.arguments[0].getText(tree) !== grown.name.text) fail();
          }
          if (assignments.filter(assignment => assignment.left.getText(tree) === buffer.name.text && assignment.right.getText(tree) === grown.name.text).length !== 1) fail();
          const exports = node.parent.statements.filter(ts.isReturnStatement);
          if (exports.length !== 1 || !ts.isObjectLiteralExpression(exports[0].expression)) fail();
          const memory = exports[0].expression.properties.filter(property => ts.isPropertyAssignment(property) && property.name.text === 'memory');
          if (memory.length !== 1 || !ts.isCallExpression(memory[0].initializer) || memory[0].initializer.expression.getText(tree) !== 'Object.create') fail();
          // The constructor can be missing or denied by the host. No codec logic is
          // compiled to Wasm: Memory supplies only per-invocation backing storage.
          edits.push([buffer.parent.parent.getStart(tree), buffer.parent.parent.getStart(tree), `var linearMemory;
 try {
  if (${name === 'zstd' ? 'usePages && ' : ''}typeof WebAssembly === 'object' && typeof WebAssembly.Memory === 'function') linearMemory = new WebAssembly.Memory({ initial: ${Number(length.text) / 65536} });
 } catch { linearMemory = undefined; }
 `]);
          edits.push([buffer.initializer.getStart(tree), buffer.initializer.end, 'linearMemory ? linearMemory.buffer : ' + buffer.initializer.getText(tree)]);
          edits.push([allocate.getStart(tree), copy.end, `var ${grown.name.text};
 try {
  if (linearMemory) {
   linearMemory.grow(${node.parameters[0].name.text});
   ${grown.name.text} = linearMemory.buffer;
  } else {
   ${grown.name.text} = ${grown.initializer.getText(tree)};
   ${source.slice(copyView.getStart(tree), copy.end)}
  }
 } catch { return -1; }`]);
          edits.push([memory[0].initializer.getStart(tree), memory[0].initializer.getStart(tree), 'linearMemory || ']);
        }
        growthFunctions++;
      }
      ts.forEachChild(node, inspect);
    }
    inspect(tree);
    if (growthFunctions !== 1) throw new Error('Missing unique memory growth function');
    let wrapped = source;
    for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) wrapped = wrapped.slice(0, start) + replacement + wrapped.slice(end);
    wrapped = 'export default function createCodec(wasi_snapshot_preview1' + (name === 'zstd' ? ', usePages = false' : '') + ') {\n' + wrapped + '\nreturn retasmFunc;\n}\n';
    const result = await transform(wrapped, { loader: 'js', format: 'esm', target: 'es2022', minify: true, legalComments: 'inline', banner: '/*! Native codec: ' + name + ' ' + codec.tag + '. See ../LICENSES.txt and ../sources.json. */' });
    const bytes = Buffer.from(result.code);
    const path = 'generated/' + name + '.mjs';
    await writeFile(join(directory, path), bytes);
    artifacts.push({ path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  manifest.artifacts = artifacts;
  manifest.profile.transform = "Binaryen wasm2js132; AST instance-factory isolation, memory.grow failure repair and XZ / opt-in Zstandard page-backed memory with ArrayBuffer fallback; esbuild minify with legal comments";
  await writeFile(join(directory, 'sources.json'), JSON.stringify(manifest, null, 2) + '\n');
} finally {
  await rm(temporary, { recursive: true, force: true });
}
