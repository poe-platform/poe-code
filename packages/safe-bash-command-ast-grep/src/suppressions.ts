import type { CodeTree } from "@poe-code/ts-ast";

// Zero-based match start lines; -1 denotes a whole-file directive. Null suppresses all IDs.
export function collectSuppressions(tree: CodeTree, signal: AbortSignal): Map<number, Set<string> | null> {
  const suppressions = new Map<number, Set<string> | null>();
  for (const node of tree.walk()) {
    signal.throwIfAborted();
    if (!node.kind.toLowerCase().includes("comment")) continue;
    const text = node.text;
    const start = text.search(/\p{Alphabetic}/u);
    // Like upstream, a mention after any alphabetic prose is not a directive.
    if (start < 0 || !text.startsWith("ast-grep-ignore", start)) continue;
    const after = text.slice(start + "ast-grep-ignore".length).trim();
    const colon = after.indexOf(":");
    const ids = colon < 0 ? null : new Set(after.slice(colon + 1).split(",")
      .map(id => id.trimStart().split(" ", 1)[0]!));
    // The lossless tree also contains whitespace siblings absent from upstream's tree.
    let previous = node.previousSibling;
    while (previous?.kind === "Trivia") previous = previous.previousSibling;
    let next = node.nextSibling;
    while (next?.kind === "Trivia") next = next.nextSibling;
    const trailing = previous?.end.line === node.start.line;
    const file = node.start.line === 0 && !trailing && (!next || next.start.line >= 2);
    const line = file ? -1 : trailing ? previous!.start.line : node.start.line + 1;
    suppressions.set(line, ids);
    if (file && ids === null) break;
  }
  return suppressions;
}
