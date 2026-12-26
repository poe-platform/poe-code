import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogueTranslation, cataloguePaths } from './locale.js';

// GNU MO bytes used by the recorded Bash locale-quoting cases.
const catalogue = Uint8Array.from(Buffer.from('3hIElQAAAAAGAAAAHAAAAEwAAAAAAAAAAAAAAAAAAAB8AAAACwAAAH0AAAAGAAAAiQAAAAYAAACQAAAABgAAAJcAAAAGAAAAngAAADgAAAClAAAACgAAAN4AAAASAAAA6QAAAAQAAAD8AAAAAwAAAAEBAAAKAAAABQEAAABIZWxsbyAkbmFtZQBlZmZlY3QAZXNjYXBlAHF1b3RlZABzaW1wbGUAQ29udGVudC1UeXBlOiB0ZXh0L3BsYWluOyBjaGFyc2V0PVVURi04Ckxhbmd1YWdlOiBlbl9VUwoASG9sYSAkbmFtZQAkKHByaW50ZiBleGVjdXRlZCkAYVxuYgBhImIAdHJhbnNsYXRlZAA=', 'base64'));

for (const endian of ['little', 'big']) test(`GNU MO ${endian} byte order`, () => {
  const bytes = catalogue.slice();
  if (endian === 'big') for (let offset = 0; offset < 124; offset += 4) bytes.subarray(offset, offset + 4).reverse();
  for (const [message, translated] of [['Hello $name', 'Hola $name'], ['simple', 'translated'], ['effect', '$(printf executed)'], ['quoted', 'a"b'], ['escape', 'a\\nb']]) {
    assert.equal(catalogueTranslation(bytes, message!, () => {}), translated);
  }
  assert.equal(catalogueTranslation(bytes, 'missing', () => {}), null);
  assert.equal(catalogueTranslation(bytes, '', () => {}), null);
});

for (const offset of [0, 4, 8, 12, 16, 28, 32, 76, 80]) test(`reject invalid GNU MO field ${offset}`, () => {
  const bytes = catalogue.slice();
  new DataView(bytes.buffer).setUint32(offset, 0xffffffff, true);
  assert.equal(catalogueTranslation(bytes, 'simple', () => {}), null);
});

test('reject truncated strings, missing terminators and malformed UTF-8', () => {
  for (const length of [0, 4, 27, 123, catalogue.length - 1]) assert.equal(catalogueTranslation(catalogue.subarray(0, length), 'simple', () => {}), null);
  const missingNul = catalogue.slice(); missingNul[136] = 65;
  assert.equal(catalogueTranslation(missingNul, 'simple', () => {}), null);
  const invalidUtf8 = catalogue.slice(); invalidUtf8[261] = 255;
  assert.equal(catalogueTranslation(invalidUtf8, 'simple', () => {}), null);
});

test('catalogue processing uses the supplied work budget', () => {
  let used = 0;
  assert.throws(() => catalogueTranslation(catalogue, 'simple', count => { used += count; if (used > 50) throw new Error('budget'); }), /budget/);
  assert.ok(used > 50);
});

test('locale fallback preserves GNU specificity order', () => {
  assert.deepEqual(cataloguePaths({ locale: 'sr_RS.UTF-8@latin', language: '', domain: 'app', directory: '/locale', cwd: '/' }, () => {}), [
    '/locale/sr_RS.UTF-8@latin/LC_MESSAGES/app.mo', '/locale/sr_RS.utf8@latin/LC_MESSAGES/app.mo', '/locale/sr_RS@latin/LC_MESSAGES/app.mo',
    '/locale/sr.UTF-8@latin/LC_MESSAGES/app.mo', '/locale/sr.utf8@latin/LC_MESSAGES/app.mo', '/locale/sr@latin/LC_MESSAGES/app.mo',
    '/locale/sr_RS.UTF-8/LC_MESSAGES/app.mo', '/locale/sr_RS.utf8/LC_MESSAGES/app.mo', '/locale/sr_RS/LC_MESSAGES/app.mo',
    '/locale/sr.UTF-8/LC_MESSAGES/app.mo', '/locale/sr.utf8/LC_MESSAGES/app.mo', '/locale/sr/LC_MESSAGES/app.mo',
  ]);
});

test('LANGUAGE ordering, duplicate suppression, C termination and relative directory', () => {
  assert.deepEqual(cataloguePaths({ locale: 'en_US.utf8', language: ':fr:fr:de:C:en_US', domain: 'app', directory: 'locale', cwd: '/work' }, () => {}), [
    '/work/locale/fr/LC_MESSAGES/app.mo', '/work/locale/de/LC_MESSAGES/app.mo',
  ]);
});

test('C/POSIX and unset domains never select a catalogue', () => {
  for (const locale of ['C', 'POSIX', '', 'C.UTF-8', 'C.utf8']) assert.deepEqual(cataloguePaths({ locale, language: 'fr', domain: 'app', directory: '/locale', cwd: '/' }, () => {}), []);
  assert.deepEqual(cataloguePaths({ locale: 'en_US.utf8', language: 'fr', domain: '', directory: '/locale', cwd: '/' }, () => {}), []);
});

test('catalogue paths preserve filesystem traversal and byte-valued names', () => {
  assert.deepEqual(cataloguePaths({ locale: 'en', language: '', domain: 'app', directory: 'link/../locale', cwd: '/work' }, () => {}), ['/work/link/../locale/en/LC_MESSAGES/app.mo']);
  assert.deepEqual(cataloguePaths({ locale: 'en', language: '', domain: 'app', directory: [47, 255], cwd: '/' }, () => {}), [
    [47, 255, ...new TextEncoder().encode('/en/LC_MESSAGES/app.mo')],
  ]);
});
