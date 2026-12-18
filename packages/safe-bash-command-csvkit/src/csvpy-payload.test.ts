import {afterEach, expect, test, vi} from 'vitest';
import {createDefaultCsvpyInterpreter} from './default-csvpy.js';
import type {CsvpyConvertedInput, InterpreterWorkBudget} from './contracts.js';
import type {Message} from './python-worker-contract.js';

vi.mock('../dist/python-worker-source.js', () => ({source: 'worker'}));
vi.mock('../dist/python-worker-wheels.js', () => ({source: 'wheels'}));
vi.mock('#csvpy-worker', () => ({createPythonWorker: vi.fn()}));
import {createPythonWorker} from '#csvpy-worker';

afterEach(() => {vi.restoreAllMocks(); vi.clearAllMocks();});

const table = {headers: ['a'], columns: [{name: 'a', type: 'Text' as const}], rows: [['x'.repeat(128)]]};
const input: CsvpyConvertedInput = {
  mode: 'agate', settings: {}, reader: async () => [][Symbol.iterator](),
  table: async () => ({...table, rawRows: []}), retainOutput() {}, async write() {}
};
const work: InterpreterWorkBudget = {limit: Infinity, consume() {}};

test('payload memory denial precedes JSON serialization, transfer allocation and worker creation', async () => {
  const stringify = vi.spyOn(JSON, 'stringify');
  const allocation = vi.spyOn(globalThis, 'SharedArrayBuffer');
  await expect(createDefaultCsvpyInterpreter().loadConverted!({...input,
    retainOutput() {throw Error('denied');}
  }, new AbortController().signal, work)).rejects.toThrow('denied');
  expect(stringify).not.toHaveBeenCalled();
  expect(allocation).not.toHaveBeenCalled();
  expect(createPythonWorker).not.toHaveBeenCalled();
});

test('admitted payload preserves JSON content, BigInts and Unicode with exact retained accounting', async () => {
  const text = 'x'.repeat(1023) + '💠"\\\n\b\f\r\t\0é\ud800x\udc00';
  const data = {...table, headers: [text], rows: [[text, {kind: 'decimal' as const, value: '1.25'}, null, true]]};
  const settings = {large: -(10n ** 1100n + 123n), small: 42n, zero: 0n, infinity: Infinity, absent: undefined, list: [undefined, NaN, false]};
  const expected = JSON.stringify({mode: 'agate', settings, table: data}, (_, value: unknown) => typeof value === 'bigint' ? value.toString() : value);
  let retained = 0;
  let receive!: (message: Message) => void;
  const postMessage = vi.fn(() => {receive({type: 'done', exitCode: 0, work: 0});});
  vi.mocked(createPythonWorker).mockReturnValue({postMessage, onMessage(callback) {receive = callback;}, terminate() {}});
  const signal = new AbortController().signal;
  const session = await createDefaultCsvpyInterpreter().loadConverted!({...input, settings,
    table: async () => ({...data, rawRows: []}), retainOutput(bytes) {
      retained += bytes;
      if (retained > expected.length * 4 + 65544) throw Error('overcharged');
    }
  }, signal, work);
  await expect(session.interact('', signal)).resolves.toBe(0);
  expect(postMessage.mock.calls[0]).toEqual([expect.objectContaining({payload: expected})]);
  expect(retained).toBe(expected.length * 4 + 65544);
});

test('host serialization consumes finite work before allocating a transfer buffer', async () => {
  const allocation = vi.spyOn(globalThis, 'SharedArrayBuffer');
  let consumed = 0;
  await expect(createDefaultCsvpyInterpreter().loadConverted!(input, new AbortController().signal, {
    limit: 64, consume(units = 1) {consumed += units; if (consumed > 64) throw Error('work denied');}
  })).rejects.toThrow('work denied');
  expect(allocation).not.toHaveBeenCalled();
  expect(createPythonWorker).not.toHaveBeenCalled();
});

test.each(['one long cell', 'many rows', 'large BigInt'])('host serialization yields for cancellation with %s', async shape => {
  const controller = new AbortController();
  const allocation = vi.spyOn(globalThis, 'SharedArrayBuffer');
  const reason = Error('cancelled during serialization');
  let scheduled = false;
  const rows = shape === 'one long cell' ? [['x'.repeat(32768)]] : Array.from({length: 4096}, () => ['x']);
  await expect(createDefaultCsvpyInterpreter().loadConverted!({...input,
    table: async () => ({...table, rows, rawRows: []}),
    settings: shape === 'large BigInt' ? {value: 10n ** 8192n} : {},
    retainOutput() {if (!scheduled) {scheduled = true; setImmediate(() => controller.abort(reason));}}
  }, controller.signal, work)).rejects.toBe(reason);
  expect(allocation).not.toHaveBeenCalled();
  expect(createPythonWorker).not.toHaveBeenCalled();
});

test('cell admission includes JSON escapes before serializing the cell', async () => {
  const cell = '\0'.repeat(1024);
  const stringify = vi.spyOn(JSON, 'stringify');
  const allocation = vi.spyOn(globalThis, 'SharedArrayBuffer');
  let retained = 0;
  await expect(createDefaultCsvpyInterpreter().loadConverted!({...input,
    table: async () => ({...table, rows: [[cell]], rawRows: []}),
    retainOutput(bytes) {retained += bytes; if (retained > 65544 + 8192) throw Error('denied');}
  }, new AbortController().signal, work)).rejects.toThrow('denied');
  expect(stringify.mock.calls.some(([value]) => value === cell)).toBe(false);
  expect(allocation).not.toHaveBeenCalled();
  expect(createPythonWorker).not.toHaveBeenCalled();
});
