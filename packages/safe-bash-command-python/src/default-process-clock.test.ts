import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ConsoleStdout, File, OpenFile, WASI, wasi as defs } from '@bjorn3/browser_wasi_shim';

const module = WebAssembly.compile(await readFile(new URL('./vendor/python.wasm', import.meta.url)));

// This tests units in the actual guest, not whether emulated elapsed time is CPU time.
for (const step of [1_000_000_000n, 10_000_000n]) {
  for (const suffix of ['', '_ns']) {
    test(`bundled process_time${suffix} preserves clock units with ${step}ns steps`, async () => {
      let stdout = '', stderr = '';
      const wasi = new WASI(['python', '-c', `import time, os, json
c = time.process_time${suffix}()
w = time.perf_counter${suffix}()
cpu = time.process_time${suffix}() - c
wall = time.perf_counter${suffix}() - w
m = time.monotonic${suffix}()
monotonic = time.monotonic${suffix}() - m
a = os.times()
b = os.times()
print(json.dumps([cpu, wall, monotonic, b.user - a.user, b.elapsed - a.elapsed]))
`], ['LC_ALL=C', 'TZ=UTC'], [
        new OpenFile(new File([])),
        new ConsoleStdout(bytes => { stdout += new TextDecoder().decode(bytes); }),
        new ConsoleStdout(bytes => { stderr += new TextDecoder().decode(bytes); }),
      ]);
      let now = 1_000_000_000n;
      const original = wasi.wasiImport.clock_time_get!;
      wasi.wasiImport.clock_time_get = (id: number, precision: bigint, pointer: number) => {
        if (id !== defs.CLOCKID_MONOTONIC) return original(id, precision, pointer);
        new DataView(wasi.inst.exports.memory.buffer).setBigUint64(pointer, now, true);
        now += step;
        return 0;
      };
      const instance = await WebAssembly.instantiate(await module, {
        wasi_snapshot_preview1: wasi.wasiImport,
        python_threads: { yield() { throw new Error('unexpected thread yield'); } },
      });
      (instance.exports.__set_stack_limits as (top: number, bottom: number) => void)(
        (instance.exports.__stack_pointer as WebAssembly.Global).value, 128,
      );
      assert.equal(wasi.start(instance as Parameters<WASI['start']>[0]), 0, stderr);
      assert.equal(stderr, '');
      const unit = Number(step) / (suffix ? 1 : 1e9);
      const actual = JSON.parse(stdout) as number[];
      const expected = [3 * unit, 3 * unit, unit, 2 * Number(step) / 1e9, 2 * Number(step) / 1e9];
      for (let index = 0; index < expected.length; index++) {
        assert.ok(Math.abs(actual[index]! - expected[index]!) < 1e-9,
          `clock ${index}: expected ${expected[index]}, got ${actual[index]}`);
      }
    });
  }
}
