import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const consumer = process.env.SAFE_BASH_PYTHON_CONSUMER_DIR;
if (!consumer) throw new Error('SAFE_BASH_PYTHON_CONSUMER_DIR must name an installed standalone package with pinned Pyodide');

test('installed Python reads, imports and publishes bounded outputs on flat and delayed immutable backends', { timeout: 90000 }, async context => {
  const fixtureSource = readFileSync(new URL('../../../../safe-fs/tests/integration/object-staging-store.mjs', import.meta.url), 'utf8')
    .replace("'@poe-code/safe-fs/core'", "'@poe-platform/safe-fs/core'");
  const source = `
    ${fixtureSource}
    import assert from 'node:assert/strict';
    import { Shell, pythonCommands } from '@poe-platform/safe-bash';
    import { createNodePythonWorker } from '@poe-platform/safe-bash/commands/python/node';
    import { createObjectPublicationFuseFileSystem, statFusePath } from '@poe-platform/safe-fs/core';
    import { createObjectFilePublicationConformanceCases } from '@poe-platform/safe-fs/testing/object-publication';
    const encoder = new TextEncoder();
    const python = ${JSON.stringify(`from pathlib import Path
import helper, os
assert helper.answer == 42
assert Path('/input.txt').read_text() == 'canonical input'
with open('/binary', 'rb') as source:
 source.seek(131071)
 assert source.read(4) == bytes([255, 0, 1, 2])
with open('/output', 'w+b') as output:
 for index in range(32):
  output.write(bytes([index]) * 65536)
  output.flush()
  os.fsync(output.fileno())
 output.seek(65536)
 assert output.read(3) == bytes([1, 1, 1])
 output.truncate(65538)
 output.flush()
 os.fsync(output.fileno())
with open('/output', 'ab') as output:
 output.write(b'end')
assert Path('/output').stat().st_size == 65541
assert Path('/output').read_bytes()[-5:] == bytes([1, 1]) + b'end'
print('files, imports, binary reads, flush, truncate and append passed')
`)};
    function fixture(delayed) {
      const events = { acquired: 0, released: 0, publications: 0, publishedBytes: 0, largestRead: 0, largestChunk: 0 };
      async function delay(options) {
        options?.signal?.throwIfAborted();
        if (delayed) await new Promise(resolve => setTimeout(resolve, 1));
        options?.signal?.throwIfAborted();
      }
      const { store } = createStagingStore({ events, chunkBytes: 65536,
        async upload(source, options) {
          const data = new Uint8Array(Number(options.size)); let offset = 0;
          for await (const chunk of source) {
            await delay(options); events.largestChunk = Math.max(events.largestChunk, chunk.length);
            data.set(chunk, offset); offset += chunk.length;
          }
          assert.equal(BigInt(offset), options.size);
          return { data, size: options.size };
        },
        async openPayload(file) { return {
          async read(position, count, options) {
            await delay(options); events.largestRead = Math.max(events.largestRead, count);
            return file.data.slice(Number(position), Number(position) + count);
          }, async close() {},
        }; },
      });
      // This fixture keeps acknowledged payloads in memory. Validate the native
      // handle before acknowledging synchronization; no disk durability claim.
      store.fsync = async (ino, fh, dataOnly, options) => {
        if (typeof dataOnly !== 'boolean') throw new FsError('EINVAL');
        await store.fileInfo(ino, fh, options);
      };
      return { store, events, async dispose() { await store.destroy(); assert.equal(events.released, events.acquired); } };
    }
    for (const delayed of [false, true]) {
      for (const entry of createObjectFilePublicationConformanceCases({ createFixture: () => fixture(delayed) })) await entry.run();
      const backend = fixture(delayed);
      for (const [name, data] of [
        ['input.txt', encoder.encode('canonical input')], ['helper.py', encoder.encode('answer = 42')],
        ['main.py', encoder.encode(python)], ['binary', Uint8Array.from({ length: 16 * 1024 * 1024 }, (_, index) => index % 256)],
      ]) {
        const file = await backend.store.create(backend.store.root, encoder.encode(name), { flag: 'wx', access: 'readwrite' });
        try {
          const version = await backend.store.publishVersion(file.ino, file.fh, file.attr.revision,
            (async function* () { for (let offset = 0; offset < data.length; offset += 65536) yield data.subarray(offset, offset + 65536); })(),
            { size: BigInt(data.length), mode: 0o644 });
          await version.close();
        } finally { await backend.store.release(file.ino, file.fh); await backend.store.forget(file.ino, 1); }
      }
      const fs = createObjectPublicationFuseFileSystem(backend.store, { chunkBytes: 65536, maxStagedBytes: 131072 });
      let retired = 0;
      const shell = new Shell({ fs }).use(pythonCommands({ createWorker() {
        const endpoint = createNodePythonWorker({ trustedPython: true, runtimeModuleURL: import.meta.resolve('pyodide/pyodide.mjs') });
        return { ...endpoint, async terminate() { await endpoint.terminate(); retired++; } };
      } }));
      try {
        const result = await shell.exec('python /main.py');
        assert.equal(result.exitCode, 0, result.stderr);
        assert.match(result.stdout, /append passed/);
        assert.equal((await statFusePath(backend.store, '/output')).size, 65541n);
        assert.ok(backend.events.largestRead <= 65536);
        assert.ok(backend.events.largestChunk <= 65536);
        assert.equal(retired, 1);
        console.log((delayed ? 'delayed' : 'flat') + ' passed');
      } finally { await shell.dispose(); await fs.destroy(); await backend.dispose(); }
    }
  `;
  const result = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: consumer, signal: context.signal, timeout: 85000, maxBuffer: 1024 * 1024,
  });
  assert.match(result.stdout, /delayed passed/);
  context.diagnostic(result.stdout.trim());
});
