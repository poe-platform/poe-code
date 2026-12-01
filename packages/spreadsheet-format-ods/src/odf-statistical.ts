/** ODF range lists separate addresses outside quoted sheet names. */
export function odfRangeAddresses(address: string, charge: (n?: number) => void): string[] {
  const addresses: string[] = []; let start = 0, quoted = false;
  for (let i = 0; i <= address.length; i++) {
    charge(); const c = address[i];
    if (c === "'") {
      if (quoted && address[i + 1] === "'") i++;
      else quoted = !quoted;
    }
    if (i === address.length || !quoted && c !== undefined && " \t\r\n".includes(c)) {
      if (i > start) addresses.push(address.slice(start, i));
      start = i + 1;
    }
  }
  return quoted ? [] : addresses;
}

/** Use bounded formula evaluation, with one population across every group range. */
export function odfStatisticalExpression(value: string, ranges: readonly string[], cell: string): string | undefined {
  if (value === "duplicate") {
    // Calc counts text separately (case-insensitively, without wildcards), and
    // omits empty cells from the population. A blank target compares as zero.
    // Multiplication makes every array element numeric, so use the portable
    // variant rather than ODF.SUMPRODUCT, which has no Excel function name.
    const count = ranges.map(range => `ORG.GNUMERIC.SUMPRODUCT(IFERROR((${range}=${cell})*IF(ISTEXT(${cell});ISTEXT(${range});ISNUMBER(${range}));0))`).join("+");
    return `AND(IF(ISTEXT(${cell});${cell}<>"";TRUE());(${count})>1)`;
  }
  const average = ["above-average", "below-average", "above-equal-average", "below-equal-average"].find(name =>
    value === name || value === name + "()" || (name.startsWith("above-") && value === name + "("));
  if (average) return `AND(ISNUMBER(${cell});${cell}${average.startsWith("above") ? ">" : "<"}${average.includes("equal") ? "=" : ""}AVERAGE(${ranges.join(";")}))`;
  const rank = ["top-elements", "bottom-elements", "top-percent", "bottom-percent"].find(name => value.startsWith(name + "(") && value.endsWith(")"));
  if (!rank) return undefined;
  const argument = value.slice(rank.length + 1, -1).trim(), count = Number(argument);
  if (!argument || !Number.isFinite(count) || count < 0 || (rank.endsWith("percent") && count > 100)) return undefined;
  const cutoff = rank.endsWith("percent") ? `INT(COUNT(${ranges.join(";")})*${count}/100)` : String(count);
  // Count strictly better values to include every tie. Calc floors percent counts.
  const better = ranges.map(range => `COUNTIF(${range};"${rank.startsWith("top") ? ">" : "<"}"&${cell})`).join("+");
  return `AND(ISNUMBER(${cell});(${better})<${cutoff})`;
}
