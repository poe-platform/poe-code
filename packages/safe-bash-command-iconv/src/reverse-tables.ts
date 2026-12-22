// Build each fixed-size index only when encoding needs it, and share JIS0208
// across the stateless and ISO-2022-JP encoders.
const reverseTables = new Map<string, Map<number, number>>();

export function reverseTable(table: string): Map<number, number> {
  return reverseTables.get(table) ?? buildReverseTable(table);
}

function buildReverseTable(table: string): Map<number, number> {
  const reverse = new Map<number, number>();
  for (let index = 0; index < table.length; index++) {
    const value = table.charCodeAt(index);
    if (value && !reverse.has(value)) reverse.set(value, index);
  }
  reverseTables.set(table, reverse);
  return reverse;
}
