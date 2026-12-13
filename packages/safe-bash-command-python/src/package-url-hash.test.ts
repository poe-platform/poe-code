import assert from 'node:assert/strict';
import test from 'node:test';
import {pythonPackageUrlHash} from './package-url-hash.js';
test('package URL hash selection matches recorded pip without URLSearchParams decoding',()=>{
 const algorithms=['sha1','sha224','sha384','sha256','sha512','md5'];
 const urls=['https://example.test/source.zip',...algorithms.flatMap(name=>[
  'https://example.test/source.zip#'+name+'=abc123',
  'https://example.test/source.zip?'+name+'=abc#sha256=def',
  'https://example.test/source.zip#'+name+'=ABC',
  'https://example.test/source.zip#'+name+'=abcXYZ',
  'https://example.test/source.zip#'+name+'=%61bc',
  'https://example.test/source.zip#not'+name+'=abc',
  'https://example.test/source.zip#'+name+'=&md5=def',
  'https://example.test/source.zip#'+name+'=abc&'+name+'=def',
 ])];
 // Recorded from pip 21.2.4 Link on CPython 3.11.14 for all 49 URLs above.
 const expected=[null,...algorithms.flatMap(name=>[
  [name,'abc123'],[name,'abc'],null,[name,'abc'],null,[name,'abc'],['md5','def'],[name,'abc'],
 ])];
 assert.deepEqual(urls.map(url=>pythonPackageUrlHash(url)??null),expected);
});
