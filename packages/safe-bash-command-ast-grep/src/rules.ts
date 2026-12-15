import { parseAllDocuments, parseDocument } from "yaml";
import { languageFor, findMatches, parseCode, type Language, type Pattern, type Relation } from "@poe-code/ts-ast";
export interface Fix {
  template: string;
  expandStart?: Relation;
  expandEnd?: Relation;
  title?: string;
}
export type Transform =
  | {substring: {source: string; startChar?: number; endChar?: number}}
  | {replace: {source: string; replace: string; by: string}}
  | {convert: {source: string; toCase: string; separatedBy?: string[]}}
  | {rewrite: {source: string; rewriters: string[]; joinBy?: string}};
export type FileGlob = string | {glob: string; caseInsensitive?: boolean};
export interface SearchRule {
  id?: string;
  language?: Language;
  rule: Pattern;
  fix?: string | Fix | Fix[];
  constraints?: Record<string, Pattern>;
  utils?: Record<string, Pattern>;
  transform?: Record<string, Transform>;
  rewriters?: SearchRule[];
  files?: FileGlob[];
  ignores?: FileGlob[];
  message?: string;
  severity?: string;
  note?: string;
  url?: string;
  metadata?: Record<string, unknown>;
  labels?: Record<string, {message?: string; style?: string}>;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a rule object");
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`unsupported rule field: ${key}`);
}
function string(value: unknown, key: string): asserts value is string {
  if (typeof value !== "string") throw new Error(`invalid ${key}`);
}
function strings(value: unknown, key: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) throw new Error(`invalid ${key}`);
}
function pattern(value: unknown, depth = 0, relation = false): Pattern {
  if (depth > 64) throw new Error("rule nesting limit exceeded");
  if (typeof value === "string") return value;
  const rule = object(value);
  if (!Object.keys(rule).length) throw new Error("empty rule");
  for (const [key, v] of Object.entries(rule)) {
    if (["kind", "regex", "matches"].includes(key)) string(v, key);
    else if (key === 'pattern') {
      if (typeof v === 'string') continue;
      const context = object(v);
      keys(context, ['context', 'selector', 'strictness']);
      string(context.context, 'context');
      if (context.selector !== undefined) string(context.selector, 'selector');
      if (context.strictness !== undefined && !['cst', 'smart', 'ast', 'relaxed', 'signature', 'template'].includes(String(context.strictness))) throw new Error('invalid strictness');
    } else if (["all", "any"].includes(key)) {
      if (!Array.isArray(v)) throw new Error(`invalid ${key}`);
      v.forEach(p => pattern(p, depth + 1));
    } else if (key === 'not') pattern(v, depth + 1);
    else if (["inside", "has", "follows", "precedes"].includes(key)) {
      pattern(v, depth + 1, true);
      if ((key === 'follows' || key === 'precedes') && typeof v === 'object' && v && 'field' in v) throw new Error('field is only supported in has/inside');
    } else if (key === 'stopBy' && relation) {
      if (v !== 'neighbor' && v !== 'end') pattern(object(v), depth + 1);
    } else if (key === 'field' && relation) string(v, key);
    else if (key === 'nthChild') {
      const nth = typeof v === 'number' || typeof v === 'string' ? {position: v} : object(v);
      keys(nth, ['position', 'reverse', 'ofRule']);
      if (typeof nth.position !== 'string' && (!Number.isSafeInteger(nth.position) || Number(nth.position) < 0)) throw new Error('invalid nthChild');
      if (nth.reverse !== undefined && typeof nth.reverse !== 'boolean') throw new Error('invalid reverse');
      if (nth.ofRule !== undefined) pattern(nth.ofRule, depth + 1);
    } else if (key === 'range') {
      const range = object(v);
      keys(range, ['start', 'end']);
      const start = object(range.start), end = object(range.end);
      for (const position of [start, end]) {
        keys(position, ['line', 'column']);
        for (const field of ['line', 'column']) {
          if (field === 'column' && position[field] === undefined) continue;
          if (!Number.isSafeInteger(position[field]) || Number(position[field]) < 0) throw new Error(`invalid range ${field}`);
        }
      }
      if (Number(start.line) > Number(end.line) || (start.line === end.line && Number(start.column ?? 0) > Number(end.column ?? Infinity))) throw new Error('invalid range');
    } else throw new Error(`unsupported rule field: ${key}`);
  }
  return rule as Pattern;
}
function fix(value: unknown): string | Fix | Fix[] {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(v => {
    const f = fix(v);
    if (typeof f === 'string' || Array.isArray(f) || typeof f.title !== 'string') throw new Error('fix list requires titles');
    return f;
  });
  const row = object(value);
  keys(row, ['template', 'expandStart', 'expandEnd', 'title']);
  string(row.template, 'template');
  if (row.title !== undefined) string(row.title, 'title');
  for (const key of ['expandStart', 'expandEnd']) if (row[key] !== undefined) pattern(row[key], 0, true);
  return row as unknown as Fix;
}
function transform(value: unknown): Transform {
  if (typeof value === 'string') {
    const open = value.indexOf('(');
    if (open < 1 || !value.endsWith(')')) throw new Error('invalid transform expression');
    const operation = value.slice(0, open).trim();
    const argumentsText = value.slice(open + 1, -1);
    const parts: string[] = [];
    let start = 0, quote = '', brackets = 0;
    for (let i = 0; i < argumentsText.length; i++) {
      const char = argumentsText[i]!;
      if (quote) {
        if (char === quote && argumentsText[i - 1] !== '\\') quote = '';
      } else if (char === "'" || char === '"') quote = char;
      else if (char === '[') brackets++;
      else if (char === ']') brackets--;
      else if (char === ',' && brackets === 0) { parts.push(argumentsText.slice(start, i).trim()); start = i + 1; }
    }
    parts.push(argumentsText.slice(start).trim());
    const config: Record<string, unknown> = {source: parts.shift()};
    for (const part of parts) {
      if (!part) continue;
      const equal = part.indexOf('=');
      if (equal < 1) throw new Error('invalid transform argument');
      const key = part.slice(0, equal).trim();
      const doc = parseDocument(part.slice(equal + 1).trim());
      if (doc.errors.length) throw new Error('invalid transform argument');
      config[key] = doc.toJS({maxAliasCount: 0});
    }
    value = {[operation]: config};
  }
  const row = object(value);
  const names = Object.keys(row);
  if (names.length !== 1) throw new Error('transform requires one operation');
  const name = names[0]!, config = object(row[name]);
  string(config.source, 'source');
  if (!/^\${1,3}[A-Z_][A-Z_0-9]*$/.test(config.source)) throw new Error('transform source must be a metavariable');
  if (name === 'substring') {
    keys(config, ['source', 'startChar', 'endChar']);
    for (const key of ['startChar', 'endChar']) if (config[key] !== undefined && !Number.isSafeInteger(config[key])) throw new Error(`invalid ${key}`);
  } else if (name === 'replace') {
    keys(config, ['source', 'replace', 'by']);
    string(config.replace, 'replace'); string(config.by, 'by');
    new RegExp(config.replace, 'gu');
  } else if (name === 'convert') {
    keys(config, ['source', 'toCase', 'separatedBy']);
    if (!['lowerCase', 'upperCase', 'capitalize', 'camelCase', 'snakeCase', 'kebabCase', 'pascalCase'].includes(String(config.toCase))) throw new Error('invalid toCase');
    if (config.separatedBy !== undefined) {
      strings(config.separatedBy, 'separatedBy');
      if (config.separatedBy.some(s => !['caseChange', 'dash', 'dot', 'slash', 'space', 'underscore'].includes(s))) throw new Error('invalid separatedBy');
    }
  } else if (name === 'rewrite') {
    keys(config, ['source', 'rewriters', 'joinBy']);
    strings(config.rewriters, 'rewriters');
    if (config.joinBy !== undefined) string(config.joinBy, 'joinBy');
  } else throw new Error(`invalid transform: ${name}`);
  return row as Transform;
}
function parseRule(value: unknown, language?: Language): SearchRule {
  const row = object(value);
  keys(row, ['id', 'language', 'rule', 'fix', 'message', 'severity', 'note', 'constraints', 'utils', 'transform', 'rewriters', 'files', 'ignores', 'url', 'metadata', 'labels']);
  string(row.id, 'id');
  if (!language) string(row.language, 'language');
  const result: SearchRule = {id: row.id, language: language ?? languageFor(String(row.language).toLowerCase()), rule: pattern(row.rule)};
  for (const key of ['message', 'severity', 'note', 'url'] as const) if (row[key] !== undefined && !(key === 'note' && row[key] === null)) {
    string(row[key], key); result[key] = row[key];
  }
  if (result.severity !== undefined && !['off', 'hint', 'info', 'warning', 'error'].includes(result.severity)) throw new Error('invalid severity');
  if (row.fix !== undefined) result.fix = fix(row.fix);
  for (const key of ['constraints', 'utils'] as const) if (row[key] !== undefined) {
    result[key] = Object.fromEntries(Object.entries(object(row[key])).map(([name, p]) => [name, pattern(p)]));
  }
  if (row.transform !== undefined) result.transform = Object.fromEntries(Object.entries(object(row.transform)).map(([name, t]) => [name, transform(t)]));
  if (row.rewriters !== undefined) {
    if (!Array.isArray(row.rewriters) || language) throw new Error('invalid rewriters');
    result.rewriters = row.rewriters.map(r => parseRule(r, result.language));
    if (result.rewriters.some(r => r.fix === undefined)) throw new Error('rewriter requires fix');
  }
  for (const key of ['files', 'ignores'] as const) if (row[key] !== undefined) {
    const globs = row[key];
    if (!Array.isArray(globs)) throw new Error(`invalid ${key}`);
    for (const g of globs) if (typeof g !== 'string') {
      const glob = object(g); keys(glob, ['glob', 'caseInsensitive']); string(glob.glob, 'glob');
      if (glob.caseInsensitive !== undefined && typeof glob.caseInsensitive !== 'boolean') throw new Error('invalid caseInsensitive');
    }
    result[key] = globs as FileGlob[];
  }
  if (row.metadata !== undefined) result.metadata = object(row.metadata);
  if (row.labels !== undefined) {
    const labels = object(row.labels);
    for (const label of Object.values(labels)) {
      const l = object(label); keys(l, ['message', 'style']);
      if (l.message !== undefined) string(l.message, 'label message');
      if (l.style !== undefined && !['primary', 'secondary'].includes(String(l.style))) throw new Error('invalid label style');
    }
    result.labels = labels as NonNullable<SearchRule['labels']>;
  }
  const pending = new Set<string>(), resolved = new Set<string>();
  const checkTransform = (name: string) => {
    if (resolved.has(name)) return;
    if (pending.has(name)) throw new Error(`Cyclic transform: ${name}`);
    pending.add(name);
    const t = result.transform![name]!;
    const config = Object.values(t)[0] as {source: string};
    const source = config.source.replace(/^\$+/, '');
    if (Object.hasOwn(result.transform ?? {}, source)) checkTransform(source);
    if ('rewrite' in t && !language) for (const id of t.rewrite.rewriters) {
      if (!result.rewriters?.some(r => r.id === id)) throw new Error(`Undefined rewriter: ${id}`);
    }
    pending.delete(name); resolved.add(name);
  };
  for (const name of Object.keys(result.transform ?? {})) checkTransform(name);
  // Compile even when the scan has no input files: invalid utilities must not
  // silently succeed just because there are no candidate nodes.
  const tree = parseCode('', result.language);
  findMatches(tree, result.rule, result.utils);
  for (const p of Object.values(result.constraints ?? {})) findMatches(tree, p, result.utils);
  return result;
}
export function parseRules(source: string): SearchRule[] {
  return parseAllDocuments(source).flatMap(doc => {
    if (doc.errors.length) throw new Error(doc.errors[0]!.message);
    const data: unknown = doc.toJS({maxAliasCount: 50});
    return (Array.isArray(data) ? data : [data]).map(value => parseRule(value));
  });
}
