import { hasPattern, matchPattern } from "./pattern.js";

export interface GlobPath { path: string; index: number }
export interface GlobState {
  cwd: string;
  unicode: boolean;
  phase: 'field' | 'walk' | 'read' | 'match' | 'stat' | 'finish';
  index: number;
  components: string[];
  pending: GlobPath[];
  current: GlobPath | null;
  entries: string[];
  matches: string[];
  result: string[];
}

export function globComponents(pattern: string): string[] {
  const result: string[] = [];
  let component = '';
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]!;
    if (character === '\\' && index + 1 < pattern.length && pattern[index + 1] !== '/') component += character + pattern[++index];
    else if (character === '/' || character === '\\' && pattern[index + 1] === '/') {
      if (character === '\\') index++;
      result.push(component); component = '';
    } else component += character;
  }
  result.push(component);
  return result;
}

export function literalPattern(pattern: string): string {
  let result = '';
  for (let index = 0; index < pattern.length; index++) {
    if (pattern[index] === '\\' && index + 1 < pattern.length) index++;
    result += pattern[index];
  }
  return result;
}

/** Advance plain traversal state until the next borrowed filesystem operation. */
export function advanceGlob(state: GlobState, fields: readonly string[], patterns: readonly string[], work: (amount: number) => void,
  retain: (path: string) => void): 'read' | 'stat' | 'finish' {
  for (;;) {
    work(1);
    if (state.phase === 'field') {
      if (state.index === fields.length) { state.phase = 'finish'; return 'finish'; }
      const pattern = patterns[state.index]!;
      if (!hasPattern(pattern, work)) { retain(fields[state.index]!); state.result.push(fields[state.index++]!); continue; }
      work(pattern.length);
      state.components = globComponents(pattern);
      state.pending = [{ path: '', index: 0 }];
      state.matches = [];
      state.phase = 'walk';
    }
    if (state.phase === 'match') {
      const current = state.current!;
      const pattern = state.components[current.index]!;
      const dot = pattern[0] === '.' || pattern.startsWith('\\.');
      for (const name of state.entries) {
        if (name.startsWith('.') && !dot || !matchPattern(name, pattern, work, state.unicode)) continue;
        work(current.path.length + name.length + 1);
        const path = current.path + name + (current.index + 1 < state.components.length ? '/' : '');
        retain(path);
        if (current.index + 1 === state.components.length) state.matches.push(path);
        else state.pending.push({ path, index: current.index + 1 });
      }
      state.current = null; state.entries = []; state.phase = 'walk';
    }
    if (state.phase !== 'walk') throw new Error('Invalid glob continuation');
    state.current = state.pending.pop() ?? null;
    if (!state.current) {
      state.matches.sort((left, right) => {
        work(left.length + right.length + 1);
        let a = 0, b = 0;
        while (a < left.length && b < right.length) {
          const first = left.codePointAt(a)!, second = right.codePointAt(b)!;
          if (first !== second) return first - second;
          a += first > 65535 ? 2 : 1; b += second > 65535 ? 2 : 1;
        }
        return left.length - a - (right.length - b);
      });
      if (state.matches.length) state.result.push(...state.matches);
      else { retain(fields[state.index]!); state.result.push(fields[state.index]!); }
      state.index++; state.matches = []; state.components = []; state.phase = 'field';
      continue;
    }
    const current = state.current;
    if (current.index === state.components.length) { state.phase = 'stat'; return 'stat'; }
    const component = state.components[current.index]!;
    if (hasPattern(component, work)) { state.phase = 'read'; return 'read'; }
    work(current.path.length + component.length + 1);
    const path = current.path + literalPattern(component) + (current.index + 1 < state.components.length ? '/' : '');
    retain(path);
    state.pending.push({ path, index: current.index + 1 });
    state.current = null;
  }
}
