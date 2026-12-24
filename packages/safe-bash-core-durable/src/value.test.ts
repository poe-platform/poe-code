import assert from 'node:assert/strict';
import { test } from 'node:test';
import { characterLength, equalValues, indexValue, joinValues, sliceValue, validCharacters, valueBytes, valueCharacters, valueFromBytes } from './value.js';

test('byte values round-trip every octet without confusing valid Unicode or a BOM', () => {
  for (let byte = 0; byte <= 255; byte++) {
    const input = new Uint8Array([byte]);
    const value = valueFromBytes(input);
    assert.deepEqual(valueBytes(value), input);
    assert.equal(typeof value, byte < 128 ? 'string' : 'object');
    input[0] = 0;
    assert.equal(valueBytes(value)[0], byte);
  }
  for (const text of ['', 'é', '😀', '\ufeffx', '\0']) assert.equal(valueFromBytes(valueBytes(text)), text);
  assert.deepEqual(valueFromBytes(new Uint8Array([192, 128])), [192, 128]);
});

test('joins retain split Unicode scalars, invalid bytes and byte delimiters', () => {
  assert.deepEqual(valueBytes(joinValues(['\ud83d', '\ude00', [255]])), new Uint8Array([240, 159, 152, 128, 255]));
  assert.equal(joinValues([[195], [169]]), 'é');
  assert.deepEqual(joinValues(['a', 'b'], [255]), [97, 255, 98]);
  assert.equal(joinValues([]), '');
  assert.ok(equalValues([195, 169], 'é'));
  assert.equal(equalValues([255], '�'), false);
});

test('character traversal preserves malformed and partial UTF-8, slices and byte searches', () => {
  const value = [195, 169, 255, 225, 128, 120];
  assert.deepEqual(valueCharacters(value), ['é', [255], [225], [128], 'x']);
  assert.deepEqual(valueCharacters('é', false), [[195], [169]]);
  assert.deepEqual(sliceValue(value, -3), [225, 128, 120]);
  assert.equal(sliceValue(value, 0, 2), 'é');
  assert.equal(indexValue(value, 'é'), 0);
  assert.equal(indexValue(value, 'x', 2), 5);
  assert.equal(indexValue(value, 'y'), -1);
});

test('extended multibyte units distinguish complete, incomplete, overlong and surrogate encodings', () => {
  for (const bytes of [[244,144,128,128], [248,136,128,128,128], [253,191,191,191,191,191]]) {
    assert.equal(characterLength(new Uint8Array(bytes), 0), bytes.length);
    assert.ok(validCharacters(bytes)); assert.deepEqual(valueCharacters(bytes), [bytes]);
    assert.equal(characterLength(new Uint8Array(bytes.slice(0, -1)), 0), -1);
  }
  for (const bytes of [[192,128], [224,128,128], [237,160,128], [240,128,128,128], [248,128,128,128,128], [252,128,128,128,128,128], [255]]) {
    assert.equal(characterLength(new Uint8Array(bytes), 0), 0); assert.equal(validCharacters(bytes), false);
  }
});
