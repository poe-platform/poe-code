import type { Arguments } from './argv.js';
import { Budget, XanError } from './budget.js';

export function parseJson(text: string, budget: Budget): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    budget.work();
    // Recover integer digits from the token, before Number rounding can lose them.
    if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source !== undefined && /^-?\d+$/.test(context.source)) {
      budget.work(context.source.length);
      return BigInt(context.source);
    }
    return value;
  });
}

export function parseJson(text: string, budget: Budget): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    budget.work();
    // Recover integer digits from the token, before Number rounding can lose them.
    if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source !== undefined && /^-?\d+$/.test(context.source)) {
      budget.work(context.source.length);
      return BigInt(context.source);
    }
    return value;
  });
}

export function sampleSize(args: Arguments, fallback: number): number {
  const value = args.options!.get('sample-size');
  if (value === undefined) return fallback;
  if (value === '-1') return Infinity;
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size <= 0) throw new XanError('--sample-size must be positive or -1');
  return size;
}

/** Parse a getter, never evaluate arbitrary code or traverse inherited properties. */
export function rootPath(text: string, budget: Budget): string[] {
  const path: string[] = [];
  let offset = text.startsWith('_.') ? 2 : text.startsWith('_[') ? 1 : 0;
  if (text === '_') return path;
  while (offset < text.length) {
    budget.work();
    if (text[offset] === '[') {
      offset++;
      const quote = text[offset] === '"' || text[offset] === "'" ? text[offset++] : undefined;
      let key = '';
      while (offset < text.length && text[offset] !== (quote ?? ']')) {
        let ch = text[offset++]!;
        if (quote && ch === '\\') ch = text[offset++] ?? '';
        if (!quote && (ch < '0' || ch > '9')) throw new XanError('invalid --root getter');
        key += ch;
      }
      if (!key || quote && text[offset++] !== quote || text[offset++] !== ']') throw new XanError('invalid --root getter');
      path.push(key);
    } else {
      const start = offset;
      while (offset < text.length && text[offset] !== '.' && text[offset] !== '[') offset++;
      const key = text.slice(start, offset);
      if (!key || key.trim() !== key) throw new XanError('invalid --root getter');
      path.push(key);
    }
    budget.bound('maxSelectorDepth', path.length);
    if (text[offset] === '.') { offset++; if (offset === text.length) throw new XanError('invalid --root getter'); }
    else if (offset < text.length && text[offset] !== '[') throw new XanError('invalid --root getter');
  }
  if (!path.length) throw new XanError('invalid --root getter');
  return path;
}

export function getPath(value: unknown, path: readonly string[]): unknown {
  for (const key of path) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

export function cellValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value, (_, v: unknown) => typeof v === 'bigint' ? String(v) : v);
  return String(value);
}

export function jsonColumns(rows: readonly unknown[], args: Arguments, budget: Budget): { name: string; path: string[] }[] {
  const columns = new Map<string, { name: string; path: string[] }>();
  const modelText = args.options!.get('model');
  let model: unknown;
  if (modelText !== undefined) {
    try { model = JSON.parse(modelText); }
    catch { throw new XanError('invalid JSON --model'); }
    if (model === null || typeof model !== 'object' || Array.isArray(model)) throw new XanError('--model must be an object');
  }
  const visit = (value: unknown, path: string[], modeling: boolean): void => {
    budget.work();
    budget.bound('maxSelectorDepth', path.length);
    if (path.length > 128) throw new XanError('JSON nesting exceeds 128');
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
      for (const [key, child] of Object.entries(value)) visit(child, [...path, key], modeling);
    } else {
      if (modeling && typeof value !== 'string') throw new XanError('--model leaf nodes must be strings');
      const identity = JSON.stringify(path);
      if (!columns.has(identity)) {
        budget.bound('maxColumns', columns.size + 1);
        budget.hold(64 + identity.length * 2);
        columns.set(identity, { name: modeling ? value as string : path.join('.'), path });
      }
    }
  };
  if (modelText !== undefined) visit(model, [], true);
  else {
    const count = Math.min(rows.length, sampleSize(args, 64));
    for (let i = 0; i < count; i++) visit(rows[i], [], false);
  }
  const result = [...columns.values()];
  if (modelText === undefined && args.options!.has('sort-keys')) result.sort((a, b) => {
    // Sort the complete schema, with leaves before nested groups at each level.
    for (let i = 0; i < Math.min(a.path.length, b.path.length); i++) {
      budget.work();
      const aLeaf = i === a.path.length - 1, bLeaf = i === b.path.length - 1;
      if (aLeaf !== bLeaf) return aLeaf ? -1 : 1;
      if (a.path[i] !== b.path[i]) return a.path[i]! < b.path[i]! ? -1 : 1;
    }
    return a.path.length - b.path.length;
  });
  return result;
}
