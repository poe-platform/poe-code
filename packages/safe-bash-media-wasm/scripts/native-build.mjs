import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { dirname, resolve, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../../', import.meta.url));

export async function nativeBuild(name) {
  const output = resolve(repository, 'out');
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(join(output, name + '-'));
  const temporary = join(root, 'tmp'), prefix = join(root, 'prefix');
  await mkdir(temporary); await mkdir(prefix);
  const env = { ...process.env, TMPDIR: temporary, EMCC_CORES: '1',
    PKG_CONFIG_LIBDIR: join(prefix, 'lib/pkgconfig'), SOURCE_DATE_EPOCH: '1797120000' };
  function run(command, args, cwd = root) {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.ifError(result.error);
    if (result.status !== 0) throw new Error(`${command} failed (${result.status})\n${result.stdout.slice(-4000)}\n${result.stderr.slice(-4000)}`);
    return result.stdout;
  }
  async function source(entry) {
    const bytes = entry.path ? await readFile(resolve(repository, entry.path))
      : Buffer.from(await (async () => { const response = await fetch(entry.url); assert.ok(response.ok, `Download failed: ${entry.url} (${response.status})`); return response.arrayBuffer(); })());
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, `Source checksum mismatch: ${entry.directory}`);
    const archive = join(root, basename(entry.path ?? new URL(entry.url).pathname));
    await writeFile(archive, bytes);
    run('tar', ['-xf', archive, '-C', root]);
    return join(root, entry.directory);
  }
  // The caller can use its installed pinned compiler. CI downloads the same SDK
  // to this build directory and never changes global Emscripten configuration.
  let compiler = process.env.EMCC;
  if (!compiler) {
    assert.equal(process.platform, 'linux', 'Use EMCC for a pinned compiler on this platform');
    assert.equal(process.arch, 'x64', 'Use EMCC for a pinned compiler on this architecture');
    const sdk = await source({
      directory: 'install',
      url: 'https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/32b8ae819674cb42b8ac2191afeb9571e33ad5e2/wasm-binaries.tar.xz',
      sha256: '2ad887035e3e5cac78abcaeca3b3881897f03b9919d008cbc0ef41d7641247c9',
    });
    compiler = join(sdk, 'emscripten/emcc');
  }
  compiler = resolve(compiler);
  const emscripten = dirname(compiler), upstream = dirname(emscripten);
  const config = join(root, 'em-config');
  await writeFile(config, `LLVM_ROOT = ${JSON.stringify(join(upstream, 'bin'))}\nBINARYEN_ROOT = ${JSON.stringify(upstream)}\nNODE_JS = ${JSON.stringify(process.execPath)}\n`);
  Object.assign(env, { EM_CONFIG: config, EM_CACHE: join(output, 'media-wasm-emscripten-4.0.13'),
    PATH: emscripten + ':' + env.PATH, CC: compiler, CXX: join(emscripten, 'em++'),
    AR: join(emscripten, 'emar'), RANLIB: join(emscripten, 'emranlib') });
  assert.ok(run(compiler, ['--version']).startsWith('emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 4.0.13'));
  return { root, prefix, env, emscripten, compiler, run, source };
}
