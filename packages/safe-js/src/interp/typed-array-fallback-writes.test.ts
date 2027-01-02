import {afterEach, expect, it, vi} from 'vitest';

afterEach(() => {vi.unstubAllGlobals();vi.resetModules();});

it('coerces invalid Float16 SDK writes when the host lacks Float16Array', async () => {
  vi.stubGlobal('Float16Array', undefined);
  vi.resetModules();
  const {Float16Array} = await import('./float16-array.js');
  const {createOwnedTypedArray} = await import('./typed-array.js');
  const value = createOwnedTypedArray(Float16Array, [1]);
  let calls = 0;
  for (const key of ['-0','-1','1.5','NaN','Infinity','1'])
    expect(Reflect.set(value,key,{valueOf() {calls++;return 7;}})).toBe(true);
  expect(calls).toBe(6);
  expect(value[0]).toBe(0);
  expect(() => Reflect.set(value,'-1',1n)).toThrow(TypeError);
  expect(() => Reflect.set(value,'-1',Symbol())).toThrow(TypeError);
});

it('preserves borrowed Float16 SDK write receivers without a native constructor', async () => {
  vi.stubGlobal('Float16Array', undefined);
  vi.resetModules();
  const {Float16Array} = await import('./float16-array.js');
  const {createOwnedTypedArray} = await import('./typed-array.js');
  const value = createOwnedTypedArray(Float16Array, [[1.5]]);
  const receiver = {};
  const raw = {valueOf() {throw new Error('Must not coerce for another receiver');}};
  expect(Reflect.set(value,'0',raw,receiver)).toBe(true);
  expect(receiver).toEqual({0:raw});
  expect(value[0]).toBe(1.5);
  expect(Reflect.set(value,'0',7,Object.freeze({}))).toBe(false);
});

it('keeps fallback Float16 indexed writes after repeated public restores', async () => {
  vi.stubGlobal('Float16Array', undefined);
  vi.resetModules();
  const {run, dump} = await import('../index.js');
  const source = 'mark();return new Float16Array([1.5]);';
  let snapshot;
  for (let cycle = 0; cycle < 3; cycle++) {
    const mark = vi.fn();
    const result = await run(source, {snapshot, bindings: {mark}});
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected typed array');
    snapshot = JSON.parse(await dump(result));
    const value = result.returnValue as object;
    let conversions = 0;
    Reflect.set(value, '-1', {valueOf() {conversions++;return 2.5;}});
    expect(conversions).toBe(1);
    const receiver = {};
    expect(Reflect.set(value, '0', 7.5, receiver)).toBe(true);
    expect(receiver).toEqual({0:7.5});
    expect(Reflect.get(value, '0')).toBe(1.5);
    expect(Reflect.set(value, '0', {valueOf() {return 2.5;}})).toBe(true);
    expect(Reflect.get(value, '0')).toBe(2.5);
    expect(mark).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
  }
});

it('rechecks fallback Float16 storage after coercion resizes or detaches it', async () => {
  vi.stubGlobal('Float16Array', undefined);
  vi.resetModules();
  const {Float16Array} = await import('./float16-array.js');
  const {createOwnedTypedArray} = await import('./typed-array.js');
  const buffer = new ArrayBuffer(2, {maxByteLength: 4});
  const value = createOwnedTypedArray(Float16Array, [buffer]);
  expect(Reflect.set(value, '0', {valueOf() {buffer.resize(0);return 7.5;}})).toBe(true);
  buffer.resize(2);
  expect(value[0]).toBe(0);
  expect(Reflect.set(value, '0', {valueOf() {buffer.transfer();return 7.5;}})).toBe(true);
  expect(value[0]).toBeUndefined();
});
