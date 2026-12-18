import type { CsvBudget } from './index.js';

/** Python's quoted string spelling for csvkit argument and column diagnostics. */
export function quoteCsvDiagnostic(value: string, budget: CsvBudget): string {
  budget.charge('work', value.length * 3 + 1);
  budget.charge('retainedBytes', value.length * 20 + 4);
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let result = quote;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (char === quote || char === '\\') result += '\\' + char;
    else if (char === '\n') result += '\\n';
    else if (char === '\r') result += '\\r';
    else if (char === '\t') result += '\\t';
    else if (char !== ' ' && /[\p{C}\p{Z}]/u.test(char)) {
      const width = code <= 255 ? 2 : code <= 65535 ? 4 : 8;
      result += '\\' + (width === 2 ? 'x' : width === 4 ? 'u' : 'U') + code.toString(16).padStart(width, '0');
    } else result += char;
  }
  return result + quote;
}
