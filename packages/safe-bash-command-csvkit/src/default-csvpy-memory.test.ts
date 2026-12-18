import {afterEach, expect, test, vi} from 'vitest';
import {createDefaultCsvpyInterpreter} from './default-csvpy.js';
import type {CsvpyConvertedInput} from './contracts.js';

vi.mock('#csvpy-worker', () => ({createPythonWorker: vi.fn(() => {throw Error('unexpected worker creation');})}));
import {createPythonWorker} from '#csvpy-worker';

afterEach(() => {vi.restoreAllMocks(); vi.clearAllMocks();});

const table = {headers: [], columns: [], rows: []};
const input: CsvpyConvertedInput = {
  mode: 'reader', settings: {}, reader: async () => [][Symbol.iterator](),
  table: async () => ({...table, rawRows: []}), retainOutput() {}, async write() {}
};
const work = {limit: Infinity, consume() {}};

test.each(['reader', 'dict', 'agate'] as const)('%s admits the whole shared allocation before construction', async mode => {
  const payloadBytes = JSON.stringify({mode, settings: {}, ...(mode === 'agate' ? {table} : {})}).length * 4;
  const allocation = vi.spyOn(globalThis, 'SharedArrayBuffer');
  const read = vi.fn(input.reader);
  for (const limit of [1024, payloadBytes + 65544 - 1, payloadBytes + 65544]) {
    allocation.mockClear();
    let retained = 0;
    const loading = createDefaultCsvpyInterpreter().loadConverted!({...input, mode, reader: read, retainOutput(bytes) {
      expect(allocation).not.toHaveBeenCalled();
      if (retained + bytes > limit) throw Error('retained byte budget exceeded');
      retained += bytes;
    }}, new AbortController().signal, work);
    if (limit < payloadBytes + 65544) {
      await expect(loading).rejects.toThrow('retained byte budget exceeded');
      expect(allocation).not.toHaveBeenCalled();
    } else {
      const session = await loading;
      expect(retained).toBe(limit);
      expect(allocation).toHaveBeenCalledExactlyOnceWith(65544);
      const closing = session.close();
      expect(session.close()).toBe(closing);
      await closing;
      await expect(session.interact('', new AbortController().signal)).rejects.toThrow('csvpy session closed');
    }
    expect(createPythonWorker).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  }
});

test.each(['before loading', 'during table loading'])('cancellation %s prevents allocation and admission', async timing => {
  const controller = new AbortController();
  const reason = Error('cancelled');
  const retainOutput = vi.fn();
  const allocation = vi.spyOn(globalThis, 'SharedArrayBuffer');
  if (timing === 'before loading') controller.abort(reason);
  await expect(createDefaultCsvpyInterpreter().loadConverted!({...input, mode: 'agate', retainOutput,
    async table() {controller.abort(reason); return {...table, rawRows: []};}
  }, controller.signal, work)).rejects.toBe(reason);
  expect(retainOutput).not.toHaveBeenCalled();
  expect(allocation).not.toHaveBeenCalled();
  expect(createPythonWorker).not.toHaveBeenCalled();
});
