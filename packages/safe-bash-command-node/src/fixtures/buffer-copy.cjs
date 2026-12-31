const rows = [];
function copy(label, source, target, args, sourceStorage = source, targetStorage = target) {
  let result;
  try { result = source.copy(target, ...args); }
  catch (error) { result = [error.name, error.code ?? null]; }
  rows.push([label, result, Array.from(sourceStorage), Array.from(targetStorage)]);
}

for (const length of [0, 3]) {
  for (const [label, args] of [
    ['negative target', [-1]], ['negative source', [0, -1]],
    ['source past end', [0, length + 1]], ['negative end', [0, 0, -1]],
  ]) {
    const source = Buffer.from([90, 1, 2, 3, 91]), target = Buffer.from([80, 9, 9, 9, 81]);
    copy(label + '/' + length, source.subarray(1, 1 + length), target.subarray(1, 4), args, source, target);
  }
  for (const target of [[], {}]) {
    // Destination validation takes precedence over invalid copy ranges.
    copy('invalid target/' + length, Buffer.alloc(length, 1), target, [-1, -1, -1]);
  }
}

for (const [label, args] of [
  ['clipped end', [1, 0, 99]], ['reversed range', [0, 2, 1]],
  ['target past end', [99]], ['source at end', [0, 3]],
  ['fractions', [0.9, 1.9, 2.9]], ['coercion', ['1', null, '2']],
  ['nonfinite', [NaN, Infinity, Infinity]],
]) {
  const source = Buffer.from([90, 1, 2, 3, 91]), target = new Uint8Array([80, 9, 9, 9, 81]);
  copy(label, source.subarray(1, 4), target.subarray(1, 4), args, source, target);
}
for (const [start, end, targetStart] of [[0, 4, 1], [1, 5, 0]]) {
  const storage = Buffer.from([1, 2, 3, 4, 5]);
  copy('overlap/' + targetStart, storage.subarray(start, end), storage.subarray(targetStart), [], storage, storage);
}
copy('empty source', Buffer.alloc(0), Buffer.from([9]), []);
copy('empty target', Buffer.from([1]), new Uint8Array(0), []);
console.log(JSON.stringify(rows));
