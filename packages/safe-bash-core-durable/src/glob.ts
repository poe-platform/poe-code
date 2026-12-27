import { valueCharacters, joinValues, valueBytes, indexValue, sliceValue, type Value } from './value.js';
import { hasPattern, matchPattern } from "./pattern.js";

export interface GlobPath { path: Value; index: number; recursive?: 'inspect' | 'read' }
export interface GlobState {
  cwd: string;
  unicode: boolean;
  nullglob: boolean;
  failglob: boolean;
  globstar: boolean;
  extglob: boolean;
  dotglob: boolean;
  nocaseglob: boolean;
  globskipdots: boolean;
  ignore: Value[];
  phase: 'field' | 'walk' | 'read' | 'match' | 'stat' | 'descend' | 'error' | 'finish';
  index: number;
  components: Value[];
  pending: GlobPath[];
  current: GlobPath | null;
  entries: Value[];
  readPage: boolean;
  directory?: string;
  opening?: string;
  stat?: string;
  matches: Value[];
  result: Value[];
}

/** Escapes, bracket expressions and enabled extended groups protect their colons. */
export function globIgnorePatterns(value: Value, work: (amount: number) => void, extended: boolean): Value[] {
  work(value.length + 1);
  if (!value.length) return [];
  const characters = valueCharacters(value), result: Value[] = [];
  let start = 0, bracket = false, depth = 0;
  for (let index = 0; index < characters.length; index++) {
    work(1);
    const character = characters[index];
    if (character === '\\') { index++; continue; }
    if (character === '[') bracket = true;
    else if (character === ']') bracket = false;
    else if (!bracket && character === '(' && (depth > 0 || extended && ['?', '*', '+', '@', '!'].includes(characters[index - 1] as string))) depth++;
    else if (!bracket && character === ')' && depth) depth--;
    else if (character === ':' && !bracket && !depth) { result.push(joinValues(characters.slice(start, index))); start = index + 1; }
  }
  result.push(joinValues(characters.slice(start)));
  return result;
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

/** Adjacent recursive components share one walk; separators after ** collapse. */
function globStarEnd(components: readonly Value[], index: number, work: (amount: number) => void): number {
  let end = index + 1;
  while (end < components.length) {
    work(1);
    if (components[end] === '**' || components[end] === '' && end + 1 < components.length) end++;
    else break;
  }
  return end;
}

/** Retain routes selected by an lstat without following a recursive symlink. */
export function finishGlobDescent(state: GlobState, type: string, work: (amount: number) => void, retain: (path: Value) => void): void {
  const current = state.current!;
  const end = globStarEnd(state.components, current.index, work);
  if (type !== 'directory' && type !== 'symlink') return;
  work(current.path.length + 1);
  const path = joinValues([current.path, '/']);
  if (type === 'directory') { retain(path); state.pending.push({ path, index: current.index, recursive: 'read' }); }
  const suffix = end < state.components.length;
  const links = current.index > 0 || state.components.slice(current.index + 1, end + 1).includes('');
  if (suffix && (type === 'directory' || links)) { retain(path); state.pending.push({ path, index: end }); }
}

/** Advance plain traversal state until the next borrowed filesystem operation. */
export function advanceGlob(state: GlobState, fields: readonly Value[], patterns: readonly Value[], work: (amount: number) => void,
  retain: (path: Value) => void): 'read' | 'stat' | 'descend' | 'error' | 'finish' {
  for (;;) {
    work(1);
    if (state.phase === 'field') {
      if (state.index === fields.length) { state.phase = 'finish'; return 'finish'; }
      const pattern = patterns[state.index]!;
      if (!hasPattern(pattern, work, state.extglob)) { retain(fields[state.index]!); state.result.push(fields[state.index++]!); continue; }
      work(pattern.length);
      state.components = globComponents(pattern);
      state.pending = [{ path: '', index: 0 }];
      state.matches = [];
      state.phase = 'walk';
    }
    if (state.phase === 'match') {
      const current = state.current!;
      const pattern = state.components[current.index]!;
      const recursive = state.globstar && pattern === '**';
      const end = recursive ? globStarEnd(state.components, current.index, work) : current.index + 1;
      if (recursive && current.recursive !== 'read') {
        if (end === state.components.length) {
          if (current.path.length) {
            let expanded = end > current.index + 1;
            for (let part = 0; part < current.index && !expanded; part++) expanded = hasPattern(state.components[part]!, work, state.extglob);
            const path = expanded ? sliceValue(current.path, 0, -1) : current.path;
            retain(path); state.matches.push(path);
          }
        } else if (current.path.length || state.components[end] !== '' && !state.components.slice(current.index + 1, end).includes('')) {
          state.pending.push({ path: current.path, index: end });
        }
      }
      const dot = indexValue(pattern, '.') === 0 || indexValue(pattern, '\\.') === 0;
      for (let index = 0; index < state.entries.length + (state.globskipdots || !state.readPage ? 0 : 2); index++) {
        work(1);
        const name = index < state.entries.length ? state.entries[index]! : index === state.entries.length ? '.' : '..';
        if ((name === '.' || name === '..') && !dot && !state.extglob) continue;
        if (indexValue(name, '.') === 0 && !dot && !state.dotglob && !state.extglob ||
          !matchPattern(name, pattern, work, state.unicode, state.extglob, state.nocaseglob, !state.dotglob || name === '.' || name === '..')) continue;
        work(current.path.length + name.length + 1);
        const path = joinValues([current.path, name, !recursive && current.index + 1 < state.components.length ? '/' : '']);
        retain(path);
        if (recursive) {
          if (end === state.components.length) { retain(path); state.matches.push(path); }
          state.pending.push({ path, index: current.index, recursive: 'inspect' });
        } else if (current.index + 1 === state.components.length) state.matches.push(path);
        else state.pending.push({ path, index: current.index + 1 });
      }
      state.current = null; state.entries = []; state.readPage = false; state.phase = 'walk';
    }
    if (state.phase !== 'walk') throw new Error('Invalid glob continuation');
    state.current = state.pending.pop() ?? null;
    if (!state.current) {
      for (let index = 0; state.components.at(-1) === '' && index < state.matches.length; index++) {
        const path = state.matches[index]!;
        let end = path.length;
        while (end > 1 && sliceValue(path, end - 2, end) === '//') { work(1); end--; }
        if (end < path.length) { work(end); state.matches[index] = sliceValue(path, 0, end); }
      }
      if (state.ignore.length) state.matches = state.matches.filter(path => {
        work(path.length + 1);
        const components = globComponents(path);
        const name = components.at(-1);
        return name !== '.' && name !== '..' && !state.ignore.some(pattern => matchPattern(path, pattern, work, state.unicode, state.extglob, state.nocaseglob));
      });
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
    if (current.recursive === 'inspect') { state.phase = 'descend'; return 'descend'; }
    if (current.index === state.components.length) { state.phase = 'stat'; return 'stat'; }
    const component = state.components[current.index]!;
    if (hasPattern(component, work, state.extglob)) { state.phase = 'read'; return 'read'; }
    work(current.path.length + component.length + 1);
    const path = joinValues([current.path, literalPattern(component), current.index + 1 < state.components.length ? '/' : '']);
    retain(path);
    state.pending.push({ path, index: current.index + 1 });
    state.current = null;
  }
}
