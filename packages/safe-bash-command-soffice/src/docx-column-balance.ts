export interface ColumnBalanceLine {height: number; next: number}

/** Find the shortest region that fits measured lines into the requested columns.
 * The caller supplies records from memory or retained storage. Links preserve
 * document order when paragraphs were measured backwards for keep chains. */
export function* docxColumnBalance(first: number, columns: number, available: number): Generator<number, number | undefined, ColumnBalanceLine> {
  if (first <= 0) return undefined;
  let total = 0, largest = 0;
  for (let at = first; at;) {
    const line = yield at;
    total += line.height; largest = Math.max(largest, line.height); at = line.next;
  }
  let low = Math.max(largest, total / columns), high = total;
  // Fixed iteration bound, with sub-twip precision independent of document size.
  for (let pass = 0; pass < 24 && high - low > 0.000001; pass++) {
    const height = (low + high) / 2;
    let used = 0, count = 1;
    for (let at = first; at;) {
      const line = yield at;
      if (used + line.height > height) { count++; used = 0; }
      used += line.height; at = line.next;
    }
    if (count > columns) low = height; else high = height;
  }
  return high <= available + 0.000001 ? high : undefined;
}
