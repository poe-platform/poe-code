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
export function replacement(template: string, match: Match, transformed: Record<string, string> = {}, strict = true, maxBytes = Infinity): string {
  return replaceBounded(template, /\${1,3}([A-Z_][A-Z_0-9]*)/g, token => {
    const name = token[1]!;
    const text = Object.hasOwn(transformed, name) ? transformed[name] : match.captures[name]?.text;
    if (text === undefined && strict) throw new Error(`Unknown rewrite capture: ${token[0]}`);
    return text ?? '';
  }, maxBytes);
}
export function satisfiesConstraints(match: Match, rule: SearchRule): boolean {
  return Object.entries(rule.constraints ?? {}).every(([name, pattern]) => {
    const capture = match.captures[name];
    return capture !== undefined && capture.nodes.every(node => matchPattern(node, pattern, rule.utils));
  });
}
function converted(text: string, toCase: string, separatedBy = ['caseChange', 'dash', 'dot', 'slash', 'space', 'underscore']): string {
  const capitalize = (s: string) => s ? s[0]!.toUpperCase() + s.slice(1) : s;
  if (toCase === 'lowerCase') return text.toLowerCase();
  if (toCase === 'upperCase') return text.toUpperCase();
  if (toCase === 'capitalize') return capitalize(text);
  if (separatedBy.includes('caseChange')) text = text.replace(/([a-z\d])([A-Z])/g, '$1\0$2').replace(/([A-Z])([A-Z][a-z])/g, '$1\0$2');
  const separators: Record<string, string> = {dash: '-', dot: '.', slash: '/', space: ' ', underscore: '_'};
  for (const separator of separatedBy) if (separators[separator]) text = text.replaceAll(separators[separator]!, '\0');
  const words = text.split('\0').filter(Boolean);
  if (toCase === 'snakeCase' || toCase === 'kebabCase') return words.map(w => w.toLowerCase()).join(toCase === 'snakeCase' ? '_' : '-');
  return words.map((word, i) => i === 0 && toCase === 'camelCase' ? word.toLowerCase() : capitalize(word.toLowerCase())).join('');
}
export function transformations(match: Match, rule: SearchRule, maxBytes: number, depth = 0, enclosing = match): Record<string, string> {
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
          const values = transformations(combined, nestedRule, maxBytes, depth + 1, enclosing);
          const edit = fixEdit(combined, nestedRule, values, maxBytes);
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
export function fixEdit(match: Match, rule: SearchRule, transformed: Record<string, string>, maxBytes = Infinity): Edit | undefined {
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
  return {range, replacement: replacement(config.template, match, transformed, true, maxBytes)};
}
