import type { CaseClause } from "./parser.js";

type LiteralMatch = { clauseIndex: number; count: number; length: number };
type LiteralRun = { end: number; count: number; length: number; matches: Map<string, LiteralMatch> };

// Syntax owns these indexes; subjects and expanded patterns are never retained.
const indexes = new WeakMap<CaseClause[], Map<number, LiteralRun> | null>();
const maxIndexedPatterns = 8192;

export function getLiteralCaseRuns(clauses: CaseClause[]): Map<number, LiteralRun> | null {
  const cached = indexes.get(clauses);
  if (cached !== undefined) return cached;
  // Each admitted pattern is shorter than 128 UTF-16 units, bounding both
  // index storage and the synchronous work needed to build it.
  let patterns = 0;
  if (clauses.length > maxIndexedPatterns) {
    indexes.set(clauses, null);
    return null;
  }
  for (const clause of clauses) {
    patterns += clause.patterns.length;
    if (patterns > maxIndexedPatterns) {
      indexes.set(clauses, null);
      return null;
    }
  }
  const runs = new Map<number, LiteralRun>();
  let run: LiteralRun | undefined;
  for (let index = 0; index < clauses.length; index++) {
    const clause = clauses[index]!;
    if ((clause.terminator !== ";;" && clause.terminator !== "esac") || !clause.patterns.every(word => {
      const text = word.plain;
      return text !== undefined && text.length < 128 && !text.startsWith("~")
        && !text.includes("*") && !text.includes("?") && !text.includes("[")
        && !text.includes("\\") && !text.includes("(");
    })) {
      run = undefined;
      continue;
    }
    if (!run) {
      run = { end: index, count: 0, length: 0, matches: new Map() };
      runs.set(index, run);
    }
    run.end = index + 1;
    for (const word of clause.patterns) {
      const text = word.plain!;
      run.count++;
      run.length += text.length;
      if (!run.matches.has(text)) {
        run.matches.set(text, { clauseIndex: index, count: run.count, length: run.length });
      }
    }
  }
  indexes.set(clauses, runs);
  return runs;
}
