import assert from 'node:assert/strict';
import test from 'node:test';

import { readSqliteVarint, writeSqliteVarint } from './sqlite-varint.js';

// Rowid bytes retained from SQLite 3.53.0 database cells; negative rowids use
// their unsigned 64-bit representation. No native reference runs in this suite.
const rowids = [
  [72057594037927935n, 'ffffffffffffff7f'],
  [72057594037927936n, '80c080808080808000'],
  [72057594037927937n, '80c080808080808001'],
  [72057594037928063n, '80c08080808080807f'],
  [72057594037928064n, '80c080808080808080'],
  [144115188075855871n, '80ffffffffffffffff'],
  [144115188075855872n, '818080808080808000'],
  [9223372036854775807n, 'bfffffffffffffffff'],
  // Additional signed-boundary cells captured from SQLite 3.45.1.
  [-9223372036854775808n, 'c08080808080808000'],
  [-9223372036854775807n, 'c08080808080808001'],
  [-1n, 'ffffffffffffffffff'],
] as const;

for (const [rowid, hex] of rowids) {
  test(`SQLite varint matches retained rowid ${rowid} bytes and roundtrips`, () => {
    const value = BigInt.asUintN(64, rowid);
    const bytes = writeSqliteVarint(value);
    assert.equal(Buffer.from(bytes).toString('hex'), hex);
    assert.deepEqual(readSqliteVarint(bytes, 0), { value, end: hex.length / 2 });
  });
}
