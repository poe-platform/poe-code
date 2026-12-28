import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ConsoleStdout, File, OpenFile, WASI } from '@bjorn3/browser_wasi_shim';

test('bundled standard library preserves every module and shares outer compression', async () => {
  let stdout = '', stderr = '';
  const wasi = new WASI(['python', '-B', '-c', `import hashlib, json, zipfile
with zipfile.ZipFile('/usr/local/lib/python312.zip') as archive:
    digest = hashlib.sha256()
    for name in sorted(archive.namelist()):
        digest.update(name.encode())
        digest.update(bytes([0]))
        digest.update(archive.read(name))
    print(json.dumps([len(archive.infolist()), digest.hexdigest(),
                      sorted(set(info.compress_type for info in archive.infolist()))]))
`], [], [
    new OpenFile(new File([])),
    new ConsoleStdout(bytes => { stdout += new TextDecoder().decode(bytes); }),
    new ConsoleStdout(bytes => { stderr += new TextDecoder().decode(bytes); }),
  ], { debug: false });
  const { instance } = await WebAssembly.instantiate(await readFile(new URL('./vendor/python.wasm', import.meta.url)), {
    wasi_snapshot_preview1: wasi.wasiImport,
    python_threads: { yield() { throw new Error('unexpected thread yield'); } },
  });
  (instance.exports.__set_stack_limits as (top: number, bottom: number) => void)(
    (instance.exports.__stack_pointer as WebAssembly.Global).value, 128,
  );
  assert.equal(wasi.start(instance as Parameters<WASI['start']>[0]), 0, stderr);
  assert.equal(stderr, '');
  assert.deepEqual(JSON.parse(stdout), [
    460, '5e518edb7a3730a0bf5630143b7f65bca0a76e4f180381fd459b3c966a5f452a', [0],
  ]);
});
