import assert from 'node:assert/strict';
import {test} from 'node:test';
import {yamlFormat} from '../dist/yaml.js';

test('anchored YAML keys remain safe own properties through the native codec',()=>{
 const value=yamlFormat.parse('[&a __proto__, *a]: y\n&a __proto__: {polluted: true}\n&a constructor: own\n&a prototype: own\n');
 assert.deepEqual(Object.keys(value),['[ &a __proto__, *a ]','__proto__','constructor','prototype']);
 assert.equal(value['[ &a __proto__, *a ]'],'y');
 assert.deepEqual(Object.getOwnPropertyDescriptor(value,'__proto__'),{
  value:{polluted:true},enumerable:true,configurable:true,writable:true,
 });
 assert.equal(value.constructor,'own');
 assert.equal(value.prototype,'own');
 assert.equal(Object.getPrototypeOf(value),Object.prototype);
 assert.equal(value.polluted,undefined);
});
