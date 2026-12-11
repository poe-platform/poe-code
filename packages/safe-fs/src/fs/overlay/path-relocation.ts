import { dirname, isPathWithin } from "../../contracts/virtual-path.js";

export interface PathRelocation { source: string; destination: string }

// Most-specific source first: each mapping applies directly to the original
// operand, with more-specific entries carving exceptions out of its subtree.
export function movedPath(path: string, moves: PathRelocation[]): string {
  for (const move of moves) if (isPathWithin(move.source, path)) return move.destination + path.slice(move.source.length);
  return path;
}

export function appendRelocation(moves: PathRelocation[], source: string, destination: string): PathRelocation[] {
  const next: PathRelocation[] = [];
  for (const move of moves) {
    if (isPathWithin(source, move.destination)) {
      next.push({ source: move.source, destination: destination + move.destination.slice(source.length) });
    } else {
      next.push(move);
      if (isPathWithin(move.destination, source)) {
        const nested = move.source + source.slice(move.destination.length);
        // Split only the part owned by this mapping, not a prior exception.
        if (moves.find(candidate => isPathWithin(candidate.source, nested)) === move)
          next.push({ source: nested, destination });
      }
    }
  }
  // Operands outside existing mappings still start at their original path.
  if (!moves.some(move => isPathWithin(move.source, source))) next.push({ source, destination });
  next.sort((left, right) => right.source.length - left.source.length);
  const bySource = new Map(next.map(move => [move.source, move]));
  return next.filter(move => {
    // Only path ancestors can supply an inherited mapping. Do not scan
    // unrelated sources for every entry when distinct names accumulate.
    let parent: PathRelocation | undefined;
    for (let path = move.source; path !== "/";) {
      path = dirname(path);
      parent = bySource.get(path);
      if (parent) break;
    }
    const inherited = parent ? parent.destination + move.source.slice(parent.source.length) : move.source;
    // Keep identity exceptions when their parent maps somewhere else.
    return move.destination !== inherited;
  });
}
