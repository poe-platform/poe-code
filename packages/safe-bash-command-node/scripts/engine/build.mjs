import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Explicit maintenance only. Normal builds verify and copy the frozen engine.
const directory = dirname(fileURLToPath(import.meta.url));
const root = resolve(directory, '../..');
assert.equal(process.argv.length, 5, 'Usage: node scripts/engine/build.mjs NG_AMALGAM_DIRECTORY WRAPPER_SOURCE_DIRECTORY EMCC');
const [ng, wrapper, compiler] = process.argv.slice(2).map(path => resolve(path));
const manifest = JSON.parse(readFileSync(join(directory, 'sources.json'), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const outputRoot = resolve(root, '../../out');
mkdirSync(outputRoot, { recursive: true });
const output = mkdtempSync(join(outputRoot, 'node-engine-build-'));
const source = join(output, 'source');
const work = join(source, 'packages/engine');
for (const path of ['build/wrapper/browser', 'build/quickjs']) mkdirSync(join(work, path), { recursive: true });
for (const input of manifest.inputs) {
  const bytes = readFileSync(join(input.origin === 'ng' ? ng : wrapper, input.path));
  assert.equal(hash(bytes), input.sha256, `Source changed: ${input.origin}/${input.path}`);
  const target = join(source, input.origin === 'ng' ? 'vendor/quickjs-ng/' + input.path : input.path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}
for (const input of manifest.localInputs) {
  assert.equal(hash(readFileSync(join(directory, input.path))), input.sha256, `Build input changed: ${input.path}`);
}
for (const name of ['symbols.json', 'asyncify-remove.json', 'asyncify-imports.json']) {
  copyFileSync(join(directory, name), join(work, 'build/wrapper', name));
}
const temporary = join(output, 'tmp');
mkdirSync(temporary);
const upstream = resolve(dirname(compiler), '..');
const config = join(output, 'em-config');
writeFileSync(config, `LLVM_ROOT = ${JSON.stringify(join(upstream, 'bin'))}\nBINARYEN_ROOT = ${JSON.stringify(upstream)}\nNODE_JS = ${JSON.stringify(process.execPath)}\n`);
const env = { ...process.env, EM_CONFIG: config, EM_CACHE: join(outputRoot, 'node-emscripten-' + manifest.toolchain.version + '-cache'), TMPDIR: temporary };
function run(command, args, name, cwd = work) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  writeFileSync(join(output, name + '.log'), (result.stdout ?? '') + (result.stderr ?? ''));
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${name} failed; see ${output}/${name}.log`);
  return result.stdout;
}
assert.equal(run(compiler, ['--version'], 'compiler').split('\n')[0], manifest.toolchain.versionLine);
run('patch', ['-t', '-p1', '-i', join(directory, 'interface-ng18.patch')], 'wrapper-patch', source);
run('patch', ['-t', '-p1', '-i', join(directory, 'promise-rejections.patch')], 'rejection-patch', source);
run('patch', ['-t', '-p1', '-i', join(directory, 'interrupt-yield.patch')], 'interrupt-patch', source);
run('patch', ['-t', '-p1', '-i', join(directory, 'module-detection.patch')], 'module-patch', join(source, 'vendor/quickjs-ng'));
run('patch', ['-t', '-p1', '-i', join(directory, 'import-meta.patch')], 'import-meta-patch', join(source, 'vendor/quickjs-ng'));
run('patch', ['-t', '-p1', '-i', join(directory, 'emscripten-memory.patch')], 'memory-patch', join(source, 'vendor/quickjs-ng'));
const flags = [
  '-DQTS_USE_QUICKJS_NG', '-s', 'MODULARIZE=1', '-s', 'IMPORTED_MEMORY=1', '-s', 'EXPORT_NAME=QuickJSRaw',
  '-s', 'INVOKE_RUN=0', '-s', 'ALLOW_MEMORY_GROWTH=1', '-s', 'ALLOW_TABLE_GROWTH=1', '-s', 'STACK_SIZE=5MB',
  '-s', 'SUPPORT_ERRNO=0', '-s', 'IGNORE_MISSING_MAIN=0', '--no-entry', '-s', 'AUTO_JS_LIBRARIES=0',
  '-s', '-lccall.js', '-s', 'AUTO_NATIVE_LIBRARIES=0', '-s', 'AUTO_ARCHIVE_INDEXES=0', '-s', 'DEFAULT_TO_CXX=0',
  '-s', 'ALLOW_UNIMPLEMENTED_SYSCALLS=0', '-s', 'MIN_NODE_VERSION=160000', '-s', 'NODEJS_CATCH_EXIT=0',
  '-s', 'EXPORTED_RUNTIME_METHODS=@../../exportedRuntimeMethods.asyncify.json', '-s', 'ASYNCIFY=1',
  '-DQTS_ASYNCIFY=1', '-DQTS_ASYNCIFY_DEFAULT_STACK_SIZE=81920', '-s', 'ASYNCIFY_STACK_SIZE=81920',
  '-s', 'ASYNCIFY_REMOVE=@build/wrapper/asyncify-remove.json', '-s', 'ASYNCIFY_IMPORTS=@build/wrapper/asyncify-imports.json',
  // Keep the interpreter's WASM optimizer workload bounded on hosts such as Bun.
  '-lasync.js', '-Oz', '-fno-inline-functions', '-flto',
  '-s', 'BINARYEN_EXTRA_PASSES=--inline-max-combined-binary-size=0',
  '--closure', '1', '-s', 'FILESYSTEM=0',
  '--pre-js', '../../templates/pre-extension.js', '--pre-js', '../../templates/pre-wasmMemory.js',
];
run(compiler, [...flags, '-Wcast-function-type', '-c', '-o', 'build/wrapper/interface.o', '../../c/interface.c'], 'wrapper');
run(compiler, [...flags, '-D_GNU_SOURCE', '-DQJS_BUILD_LIBC', '-DCONFIG_VERSION="v' + manifest.ng.version + '"',
  '-c', '-o', 'build/quickjs/quickjs-amalgam.o', '../../vendor/quickjs-ng/quickjs-amalgam.c'], 'engine');
run(compiler, [...flags, '-s', 'EXPORT_ES6=1', '-s', 'ENVIRONMENT=web,worker', '-Wcast-function-type',
  '-s', 'EXPORTED_FUNCTIONS=@build/wrapper/symbols.json', '-o', 'build/wrapper/browser/emscripten-module.js',
  'build/wrapper/interface.o', 'build/quickjs/quickjs-amalgam.o'], 'link');
for (const artifact of manifest.artifacts) {
  const filename = artifact.path.endsWith('.wasm') ? 'emscripten-module.wasm' : 'emscripten-module.js';
  const bytes = readFileSync(join(work, 'build/wrapper/browser', filename));
  assert.equal(bytes.length, artifact.bytes, `Artifact size changed: ${artifact.path}`);
  assert.equal(hash(bytes), artifact.sha256, `Artifact is not reproducible: ${artifact.path}; inspect ${output}`);
  assert.equal(hash(readFileSync(join(root, artifact.path))), artifact.sha256, `Frozen artifact changed: ${artifact.path}`);
}
process.stdout.write(`Reproduced QuickJS-NG ${manifest.ng.version}; evidence: ${output}\n`);
