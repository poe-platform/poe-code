import { valueCharacters, joinValues, valueBytes, indexValue, type Value } from './value.js';
import { hasPattern, matchPattern } from "./pattern.js";

export interface GlobPath { path: Value; index: number }
export interface GlobState {
  cwd: string;
  unicode: boolean;
  nullglob: boolean;
  failglob: boolean;
  dotglob: boolean;
  nocaseglob: boolean;
  globskipdots: boolean;
  phase: 'field' | 'walk' | 'read' | 'match' | 'stat' | 'error' | 'finish';
  index: number;
  components: Value[];
  pending: GlobPath[];
  current: GlobPath | null;
  entries: Value[];
  matches: Value[];
  result: Value[];
}

export function globComponents(pattern: Value): Value[] {
  const result: Value[] = [], characters = valueCharacters(pattern);
  let component: Value[] = [];
  for (let index = 0; index < characters.length; index++) {
    const character = characters[index]!;
    if (character === '\\' && index + 1 < characters.length && characters[index + 1] !== '/') component.push(character, characters[++index]!);
    else if (character === '/' || character === '\\' && characters[index + 1] === '/') {
      if (character === '\\') index++;
      result.push(joinValues(component)); component = [];
    } else component.push(character);
  }
  result.push(joinValues(component));
  return result;
}

export function literalPattern(pattern: Value): Value {
  const result: Value[] = [], characters = valueCharacters(pattern);
  for (let index = 0; index < characters.length; index++) {
    if (characters[index] === '\\' && index + 1 < characters.length) index++;
    result.push(characters[index]!);
  }
  return joinValues(result);
}

/** Advance plain traversal state until the next borrowed filesystem operation. */
export function advanceGlob(state: GlobState, fields: readonly Value[], patterns: readonly Value[], work: (amount: number) => void,
  retain: (path: Value) => void): 'read' | 'stat' | 'error' | 'finish' {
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
      const dot = indexValue(pattern, '.') === 0 || indexValue(pattern, '\\.') === 0;
      for (let index = 0; index < state.entries.length + (state.globskipdots ? 0 : 2); index++) {
        work(1);
        const name = index < state.entries.length ? state.entries[index]! : index === state.entries.length ? '.' : '..';
        if ((name === '.' || name === '..') && !dot) continue;
        if (indexValue(name, '.') === 0 && !dot && !state.dotglob || !matchPattern(name, pattern, work, state.unicode, false, state.nocaseglob)) continue;
        work(current.path.length + name.length + 1);
        const path = joinValues([current.path, name, current.index + 1 < state.components.length ? '/' : '']);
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
        const a = valueBytes(left), b = valueBytes(right);
        for (let index = 0; index < Math.min(a.length, b.length); index++) {
          if (a[index] !== b[index]) return a[index]! - b[index]!;
        }
        return a.length - b.length;
      });
      if (!state.matches.length && state.failglob) { state.phase = 'error'; return 'error'; }
      if (state.matches.length) state.result.push(...state.matches);
      else if (!state.nullglob) { retain(fields[state.index]!); state.result.push(fields[state.index]!); }
      state.index++; state.matches = []; state.components = []; state.phase = 'field';
      continue;
    }
    const current = state.current;
    if (current.index === state.components.length) { state.phase = 'stat'; return 'stat'; }
    const component = state.components[current.index]!;
    if (hasPattern(component, work)) { state.phase = 'read'; return 'read'; }
    work(current.path.length + component.length + 1);
    const path = joinValues([current.path, literalPattern(component), current.index + 1 < state.components.length ? '/' : '']);
    retain(path);
    state.pending.push({ path, index: current.index + 1 });
    state.current = null;
  }
}
