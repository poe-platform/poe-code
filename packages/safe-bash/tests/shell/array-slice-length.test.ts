import assert from 'node:assert/strict';
import test from 'node:test';

import { setup } from './helpers.js';

for (const [initialize, slice, expected] of [
  ['v=(a b); i=0', '4:i++', 'selected=0 next=a i=0 values=\n'],
  ['v=(a b); i=0', '2:i++', 'selected=0 next=a i=0 values=\n'],
  ['v=(a b); i=0', ' -3:i++', 'selected=0 next=a i=0 values=\n'],
  ['v=(a b); i=0', '4:-1', 'selected=0 next=a i=0 values=\n'],
  ['v=(a b); i=0', ' -3:-1', 'selected=0 next=a i=0 values=\n'],
  ['v=(a b); i=0', '4:1/0', 'selected=0 next=a i=0 values=\n'],
  ['v=(); i=0', '0:i++', 'selected=0 next= i=0 values=\n'],
  ['v=(a b); i=0', '1:i++', 'selected=0 next=b i=1 values=\n'],
  ['v=([0]=a [4]=b [8]=c); i=1', '3:i++', 'selected=1 next= i=2 values=b\n'],
  ['v=([0]=a [4]=b [8]=c); i=1', ' -1:i++', 'selected=1 next= i=2 values=c\n'],
  ['v=([0]=a [4]=b [8]=c); i=0', '9:i++', 'selected=0 next=a i=0 values=\n'],
  ['v=([0]=a [4]=b [8]=c); i=0', ' -10:i++', 'selected=0 next=a i=0 values=\n'],
] as const) test(`array slice length evaluation: ${initialize}, ${slice}`, async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const expansion = '${v[@]:' + slice + '}';
  const result = await shell.exec(`${initialize}; chosen=("${expansion}"); say "selected=\${#chosen[@]} next=\${v[i]} i=$i values=\${chosen[*]}"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, expected);
});

test('array slice rejects a negative length at a valid sparse offset', async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('v=([0]=a [4]=b); chosen=("${v[@]:3:-1}"); say after');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /substring expression < 0/);
});
