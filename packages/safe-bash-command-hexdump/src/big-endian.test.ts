import assert from "node:assert/strict";
import test from "node:test";

test('native big-endian words, integers and floats with zero-padded final units', async (t) => {
  // Simulate the native Uint16Array byte layout before loading the command.
  // DataView continues to provide explicit endian reads on either host architecture.
  const NativeUint16Array = globalThis.Uint16Array;
  const mock = t.mock.method(globalThis, 'Uint16Array', class extends NativeUint16Array {
    constructor(values: Iterable<number>) {
      super(values);
      const view = new DataView(this.buffer);
      for (let i = 0; i < this.length; i++) view.setUint16(i * 2, this[i]!, false);
    }
  });
  const { run } = await import('./test-helpers.js');
  mock.mock.restore();
  for (const [args, hex, expected] of [
    [[], '010203', '0000000 0102 0300' + '     '.repeat(6) + '\n0000003\n'],
    [['-x'], '010203', '0000000    0102    0300' + '        '.repeat(6) + '\n0000003\n'],
    [['-e', '1/2 "%u\\n"'], '010203', '258\n768\n'],
    [['-Lalways', '-e', '1/2 "%04x_L[green:0x0102,red]\\n"'], '010203', '\x1b[32m0102\x1b[0m\n\x1b[31m0300\x1b[0m\n'],
    [['-e', '1/4 "%d\\n"'], 'fffffffe', '-2\n'],
    [['-e', '1/8 "%x\\n"'], '0102030405060708', '102030405060708\n'],
    [['-e', '1/4 "%.2f\\n"'], '3fa000003fa0', '1.25\n1.25\n'],
    [['-e', '1/8 "%.2f\\n"'], '3ff4000000000000', '1.25\n'],
    [['-e', '1/4 "%+8E\\n"'], 'ffc00000ff800001', '    -NAN\n    -NAN\n'],
    [['-e', '1/8 "%- 8g\\n"'], 'fff8000000000000fff0000000000001', '-nan    \n-nan    \n'],
    [['-e', '1/4 "%f\\n"'], 'ffc0', '-nan\n'],
    [['-e', '1/8 "%f\\n"'], 'fff8', '-nan\n'],
    [['-e', '2/1 "%02x "'], '0102', '01 02'],
  ] as const) {
    assert.deepEqual(await run([...args], Buffer.from(hex, 'hex')),
      { exitCode: 0, stderr: '', stdout: Buffer.from(expected).toString('hex') }, args.join(' '));
  }
});
