import { equalValues, indexValue, joinValues, sliceValue, type Value } from './value.js';

/** Search PATH in order, then the original source operand. */
export function sourcePaths(path: Value, search: Value | null): Value[] {
  const paths: Value[] = [];
  if (indexValue(path, '/') === -1 && search !== null) {
    let start = 0;
    while (start <= search.length) {
      const colon = indexValue(search, ':', start);
      const prefix = sliceValue(search, start, colon === -1 ? undefined : colon);
      paths.push(prefix.length ? joinValues([prefix, '/', path]) : path);
      if (colon === -1) break;
      start = colon + 1;
    }
  }
  if (!paths.some(candidate => equalValues(candidate, path))) paths.push(path);
  return paths;
}
