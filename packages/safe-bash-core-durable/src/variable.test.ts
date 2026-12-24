import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readVariable, writeVariable, readElement, writeElement, type Variables } from './variable.js';

test('array element updates preserve sparse keys and leave saved scope values unchanged', () => {
  const variables: Variables = { a: 'old' }, work = () => {};
  writeElement(variables, 'a', '7', 'seven', 'indexed', work);
  const saved = { ...variables };
  writeVariable(variables, 'a', 'new', work);
  assert.equal(readVariable(variables, 'a', work), 'new');
  assert.equal(readVariable(saved, 'a', work), 'old');
  const array = variables.a;
  assert.ok(array && typeof array === 'object' && !Array.isArray(array));
  assert.equal(readElement(array, '7', work), 'seven');
  assert.deepEqual(array.elements.map(([key]) => key), ['0', '7']);
  assert.deepEqual(JSON.parse(JSON.stringify(variables)), variables);
});

test('associative array keys keep raw byte identity and cannot collide with object prototype names', () => {
  const variables: Variables = {}, work = () => {};
  for (const [key, value] of [[[255], [254]], ['\ufffd', 'unicode'], ['__proto__', 'own'], ['constructor', 'value']] as const) {
    writeElement(variables, '__proto__', typeof key === 'string' ? key : [...key], typeof value === 'string' ? value : [...value], 'associative', work);
  }
  const array = variables.__proto__;
  assert.ok(array && typeof array === 'object' && !Array.isArray(array));
  assert.deepEqual(readElement(array, [255], work), [254]);
  assert.equal(readElement(array, '\ufffd', work), 'unicode');
  assert.equal(readElement(array, '__proto__', work), 'own');
  assert.equal(readElement(array, 'constructor', work), 'value');
  assert.equal(readVariable(variables, '__proto__', work), undefined);
  assert.equal(Object.getPrototypeOf(variables), Object.prototype);
});

test('array scans and copies charge work before mutation, retaining the original variable on budget failure', () => {
  const variables: Variables = {}, work = () => {};
  writeElement(variables, 'a', '0', 'original', 'indexed', work);
  const saved = JSON.stringify(variables), failure = new Error('work limit');
  assert.throws(() => writeElement(variables, 'a', '1', 'next', 'indexed', () => { throw failure; }), error => error === failure);
  assert.equal(JSON.stringify(variables), saved);
});
