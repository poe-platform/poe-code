import {afterEach, expect, test, vi} from 'vitest';
import type {CsvpyConvertedInput} from './contracts.js';

afterEach(() => {
  vi.doUnmock('../dist/python-worker-source.js');
  vi.doUnmock('../dist/python-worker-wheels.js');
  vi.doUnmock('#csvpy-worker');
  vi.resetModules();
});

const input: CsvpyConvertedInput = {
  mode: 'reader', settings: {}, reader: async () => [][Symbol.iterator](),
  table: async () => {throw Error('unexpected table acquisition');},
  retainOutput() {}, async write() {}
};
const work = {limit: Infinity, consume() {}};

test('codec worker creation never evaluates Python wheels', async () => {
  const wheels = vi.fn(() => {throw Error('unexpected wheel evaluation');});
  const create = vi.fn(() => {throw Error('worker boundary');});
  vi.doMock('../dist/python-worker-source.js', () => ({source: 'worker'}));
  vi.doMock('../dist/python-worker-wheels.js', wheels);
  vi.doMock('#csvpy-worker', () => ({createPythonWorker: create}));
  const {openPythonCodec} = await import('./codecs/registry.js');
  await expect(openPythonCodec('shift_jis', 'decode', new AbortController().signal)).rejects.toThrow('worker boundary');
  expect(create).toHaveBeenCalledWith('worker');
  expect(wheels).not.toHaveBeenCalled();
});

test('csvpy acquires wheels only when interacting and includes them in its worker', async () => {
  const wheels = vi.fn(() => ({source: 'const PYTHON_WHEELS = ["fixture"];\n'}));
  const create = vi.fn(() => {throw Error('worker boundary');});
  vi.doMock('../dist/python-worker-source.js', () => ({source: 'worker'}));
  vi.doMock('../dist/python-worker-wheels.js', wheels);
  vi.doMock('#csvpy-worker', () => ({createPythonWorker: create}));
  const {createDefaultCsvpyInterpreter} = await import('./default-csvpy.js');
  const signal = new AbortController().signal;
  const session = await createDefaultCsvpyInterpreter().loadConverted!(input, signal, work);
  expect(wheels).not.toHaveBeenCalled();
  await expect(session.interact('test', signal)).rejects.toThrow('worker boundary');
  expect(create).toHaveBeenCalledWith('const PYTHON_WHEELS = ["fixture"];\nworker');
  await session.close();
});

test('cancellation during wheel loading prevents worker creation', async () => {
  const controller = new AbortController();
  const create = vi.fn();
  vi.doMock('../dist/python-worker-source.js', () => ({source: 'worker'}));
  vi.doMock('../dist/python-worker-wheels.js', () => {
    controller.abort(new Error('cancelled while loading wheels'));
    return {source: 'wheels'};
  });
  vi.doMock('#csvpy-worker', () => ({createPythonWorker: create}));
  const {createDefaultCsvpyInterpreter} = await import('./default-csvpy.js');
  const session = await createDefaultCsvpyInterpreter().loadConverted!(input, controller.signal, work);
  await expect(session.interact('test', controller.signal)).rejects.toThrow('cancelled while loading wheels');
  expect(create).not.toHaveBeenCalled();
  await session.close();
});
