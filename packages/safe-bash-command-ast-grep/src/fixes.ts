import { applyEdits, matchPattern, walk, type Match, type Edit, type CodeNode } from '@poe-code/ts-ast';
import type { Fix, SearchRule } from './rules.js';
import { shellValueByteLength } from 'safe-bash-contracts/value';

function replaceBounded(source: string, regex: RegExp, replace: (match: RegExpMatchArray) => string, maxBytes: number): string {
  const chunks: string[] = [];
  let cursor = 0, bytes = 0;
  const append = (value: string) => {
    bytes += shellValueByteLength(value);
    if (bytes > maxBytes) throw new Error('output byte limit exceeded');
    chunks.push(value);
  };
  for (const match of source.matchAll(regex)) {
    append(source.slice(cursor, match.index));
    append(replace(match));
    cursor = match.index! + match[0].length;
  }
  append(source.slice(cursor));
  return chunks.join('');
}
// Native ast-grep considers leading spaces within a 512-byte lookbehind.
function nodeIndent(node: CodeNode, lines: readonly string[]): number {
  const { line, column } = node.start;
  if (column > 512 || (column === 512 && line > 0)) return 0;
  let indent = 0;
  while (indent < column && lines[line]?.[indent] === ' ') indent++;
  return indent;
}
function templateIndent(template: string, offset: number): number {
  let indent = 0, bytes = 0;
  for (let i = offset - 1; i >= 0; i--) {
    const code = template.charCodeAt(i);
    if (code >= 0xdc00 && code <= 0xdfff && i > 0 &&
      template.charCodeAt(i - 1) >= 0xd800 && template.charCodeAt(i - 1) <= 0xdbff) {
      bytes += 4;
      i--;
    } else bytes += code < 128 ? 1 : code < 2048 ? 2 : 3;
    if (bytes > 512) return 0;
    if (code === 10) return indent;
    indent = code === 32 ? indent + 1 : 0;
  }
  return indent;
}
export function replacement(template: string, match: Match, transformed: Record<string, string> = {}, strict = true, maxBytes = Infinity, lines?: readonly string[], outerIndent = lines ? nodeIndent(match.node, lines) : 0): string {
  const chunks: string[] = [];
  let cursor = 0, bytes = 0;
  const padding = (count: number) => {
    bytes += count;
    if (bytes > maxBytes) throw new Error('output byte limit exceeded');
    if (count) chunks.push(' '.repeat(count));
  };
  const append = (text: string, start: number, end: number, adjustment = 0) => {
    const first = start;
    while (start < end) {
      if (adjustment > 0 && start > first) padding(adjustment);
      if (adjustment < 0) {
        let spaces = 0;
        while (spaces < -adjustment && text[start + spaces] === ' ') spaces++;
        if (spaces === -adjustment) start += spaces;
      }
      let last = start;
      while (last < end) {
        const code = text.codePointAt(last)!;
        bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
        if (bytes > maxBytes) throw new Error('output byte limit exceeded');
        last += code > 65535 ? 2 : 1;
        if (code === 10) break;
      }
      if (last > start) chunks.push(text.slice(start, last));
      if (text[last - 1] === '\n') {
        padding(outerIndent);
        if (last === end && adjustment > 0) padding(adjustment);
      }
      start = last;
    }
  };
  for (const token of template.matchAll(/\${1,3}([A-Z_][A-Z_0-9]*)/g)) {
    append(template, cursor, token.index);
    const name = token[1]!;
    const text = Object.hasOwn(transformed, name) ? transformed[name] : match.captures[name]?.text;
    if (text === undefined && strict) throw new Error(`Unknown rewrite capture: ${token[0]}`);
    if (text) {
      const node = Object.hasOwn(transformed, name) ? undefined : match.captures[name]?.nodes[0];
      const adjustment = lines && text.includes('\n')
        ? templateIndent(template, token.index) - (node ? nodeIndent(node, lines) : 0) : 0;
      append(text, 0, text.length, adjustment);
    }
    cursor = token.index + token[0].length;
  }
  append(template, cursor, template.length);
  return chunks.join('');
}
export function satisfiesConstraints(match: Match, rule: SearchRule): boolean {
  return Object.entries(rule.constraints ?? {}).every(([name, pattern]) => {
    const capture = match.captures[name];
    return capture !== undefined && capture.nodes.every(node => matchPattern(node, pattern, rule.utils));
  });
}
function converted(text: string, toCase: string, separatedBy = ['caseChange', 'dash', 'dot', 'slash', 'space', 'underscore']): string {
  const capitalize = (s: string) => {
    if (!s) return s;
    const first = String.fromCodePoint(s.codePointAt(0)!);
    return first.toUpperCase() + s.slice(first.length);
  };
  if (toCase === 'lowerCase') return text.toLowerCase();
  if (toCase === 'upperCase') return text.toUpperCase();
  if (toCase === 'capitalize') return capitalize(text);
  const separators: Record<string, string> = {dash: '-', dot: '.', slash: '/', space: ' ', underscore: '_'};
  const delimiters = separatedBy.map(separator => separators[separator]);
  const caseChange = separatedBy.includes('caseChange');
  const words: string[] = [];
  let start = 0, offset = 0, previous = 0, nonLowercase = 0;
  for (const char of text) {
    if (delimiters.includes(char)) {
      if (start < offset) words.push(text.slice(start, offset));
      start = offset + char.length;
      nonLowercase = 0;
    } else if (caseChange) {
      const lower = /\p{Lowercase}/u.test(char);
      // Native counts uncased characters in runs too: foo2|Bar, but version2ID.
      const boundary = nonLowercase === 0 && /\p{Uppercase}/u.test(char) ? offset
        : nonLowercase >= 2 && lower ? previous : start;
      if (start < boundary) words.push(text.slice(start, boundary));
      start = boundary;
      nonLowercase = lower ? 0 : nonLowercase + 1;
    }
    previous = offset;
    offset += char.length;
  }
  if (start < text.length) words.push(text.slice(start));
  if (toCase === 'snakeCase' || toCase === 'kebabCase') return words.map(w => w.toLowerCase()).join(toCase === 'snakeCase' ? '_' : '-');
  return words.map((word, i) => i === 0 && toCase === 'camelCase' ? word.toLowerCase() : capitalize(word)).join('');
}
export function transformations(match: Match, rule: SearchRule, maxBytes: number, lines: readonly string[], depth = 0, enclosing = match): Record<string, string> {
  if (depth > 64) throw new Error('rewrite nesting limit exceeded');
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  const active = new Set<string>();
  let bytes = 0;
  const evaluate = (name: string): string => {
    if (Object.hasOwn(result, name)) return result[name]!;
    if (active.has(name)) throw new Error(`Cyclic transform: ${name}`);
    active.add(name);
    const t = rule.transform![name]!;
    const config = Object.values(t)[0] as {source: string};
    const sourceName = config.source.replace(/^\$+/, '');
    const source = Object.hasOwn(rule.transform ?? {}, sourceName) ? evaluate(sourceName) : match.captures[sourceName]?.text ?? '';
    let value: string;
    if ('substring' in t) value = Array.from(source).slice(t.substring.startChar ?? 0, t.substring.endChar).join('');
    else if ('replace' in t) value = replaceBounded(source, new RegExp(t.replace.replace, 'gu'), found =>
      t.replace.by.replace(/\$\$|\$\{([^}]+)\}|\$([A-Za-z_0-9]+)/g, (token: string, braced: string | undefined, bare: string | undefined) => {
        if (token === '$$') return '$';
        const group = braced ?? bare!;
        return /^\d+$/.test(group) ? found[Number(group)] ?? '' : found.groups?.[group] ?? '';
      }), maxBytes);
    else if ('convert' in t) value = converted(source, t.convert.toCase, t.convert.separatedBy);
    else {
      const capture = match.captures[sourceName];
      const edits: Edit[] = [];
      let end = -1;
      for (const root of capture?.nodes ?? []) for (const node of walk(root)) {
        if (node.range[0] < end) continue;
        for (const id of t.rewrite.rewriters) {
          const rewriter = rule.rewriters?.find(r => r.id === id);
          if (!rewriter) throw new Error(`Undefined rewriter: ${id}`);
          const found = matchPattern(node, rewriter.rule, rewriter.utils);
          if (!found || !satisfiesConstraints(found, rewriter)) continue;
          const combined = {...found, captures: {...enclosing.captures, ...found.captures}};
          const nestedRule = {...rewriter, ...(rule.rewriters ? {rewriters: rule.rewriters} : {})};
          const values = transformations(combined, nestedRule, maxBytes, lines, depth + 1, enclosing);
          const edit = fixEdit(combined, nestedRule, values, true, maxBytes, lines);
          if (!edit) continue;
          edits.push({range: [edit.range[0] - capture!.range[0], edit.range[1] - capture!.range[0]], replacement: edit.replacement});
          end = edit.range[1];
          break;
        }
      }
      value = t.rewrite.joinBy !== undefined ? edits.map(e => e.replacement).join(t.rewrite.joinBy) : applyEdits(source, edits);
    }
    bytes += shellValueByteLength(value);
    if (bytes > maxBytes) throw new Error('output byte limit exceeded');
    result[name] = value;
    active.delete(name);
    return value;
  };
  for (const name of Object.keys(rule.transform ?? {})) evaluate(name);
  return result;
}
export function fixEdit(match: Match, rule: SearchRule, transformed: Record<string, string>, strict: boolean, maxBytes: number, lines: readonly string[]): Edit | undefined {
  const fix = Array.isArray(rule.fix) ? rule.fix[0] : rule.fix;
  if (fix === undefined) return undefined;
  const config: Fix = typeof fix === 'string' ? {template: fix} : fix;
  const range: [number, number] = [...match.node.range];
  for (const [key, direction, index] of [['expandStart', 'previousSibling', 0], ['expandEnd', 'nextSibling', 1]] as const) {
    const expansion = config[key];
    if (!expansion) continue;
    let node: CodeNode | undefined = match.node[direction];
    while (node) {
      if (node.kind === 'Trivia') { node = node[direction]; continue; }
      if (matchPattern(node, expansion, rule.utils)) { range[index] = node.range[index]; break; }
      if (!expansion.stopBy || expansion.stopBy === 'neighbor' || (typeof expansion.stopBy === 'object' && matchPattern(node, expansion.stopBy, rule.utils))) break;
      node = node[direction];
    }
  }
  return {range, replacement: replacement(config.template, match, transformed, strict, maxBytes, lines)};
}
