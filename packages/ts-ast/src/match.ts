import { patternNode, variable } from './pattern.js';
import { walk, type CodeNode, type CodeTree, type Language, type Position } from './tree.js';

/** many distinguishes a variadic capture even when it contains zero or one node. */
export interface Capture { many?: boolean; nodes: CodeNode[]; text: string; range: [number, number] }
export interface Match { node: CodeNode; captures: Record<string, Capture>; secondary?: CodeNode[] }
export type Pattern = string | Rule;
export type Strictness = 'cst' | 'smart' | 'ast' | 'relaxed' | 'signature' | 'template';
export interface ContextualPattern { context: string; selector?: string; strictness?: Strictness }
export interface Relation extends Rule { stopBy?: 'neighbor' | 'end' | Rule; field?: string }
export interface Rule {
  pattern?: string | ContextualPattern;
  nthChild?: number | string | {position: number | string; reverse?: boolean; ofRule?: Pattern};
  range?: {start: Partial<Position> & {line: number}; end: Partial<Position> & {line: number}};
  matches?: string;
  kind?: string;
  regex?: string;
  all?: Pattern[];
  any?: Pattern[];
  not?: Pattern;
  inside?: string | Relation;
  has?: string | Relation;
  follows?: string | Relation;
  precedes?: string | Relation;
}
type Captures = Record<string, Capture>;
type MatchState = Omit<Match, 'node'>;
type Predicate = (node: CodeNode, state: MatchState) => MatchState | undefined;
// Only aliases with matching spans in the JavaScript/TypeScript grammar belong here.
// Keep CodeNode.kind unchanged: patterns and existing callers use Lezer names.
const kindAliases = new Map([
  ['function_declaration', 'FunctionDeclaration'],
  ['generator_function_declaration', 'FunctionDeclaration'],
  ['function_expression', 'FunctionExpression'],
  ['generator_function', 'FunctionExpression'],
  ['arrow_function', 'ArrowFunction'],
  ['call_expression', 'CallExpression'],
  ['new_expression', 'NewExpression'],
  ['statement_block', 'Block'],
  ['formal_parameters', 'ParamList'],
  ['arguments', 'ArgList'],
  ['expression_statement', 'ExpressionStatement'],
  ['return_statement', 'ReturnStatement'],
  ['lexical_declaration', 'VariableDeclaration'],
  ['variable_declaration', 'VariableDeclaration']
]);
function children(node: CodeNode): CodeNode[] {
  const significant = node.children.filter(n => !n.trivia &&
    !((n.kind === 'JSXText' || n.kind === 'Text') && n.text.trim() === ''));
  return significant.filter((n, i) => {
    if (n.kind === ';') return node.kind === 'ForSpec';
    if (n.kind !== ',') return true;
    // Consecutive/leading array commas represent elisions, not separators.
    return node.kind === 'ArrayExpression' && (i === 1 || significant[i - 1]?.kind === ',');
  });
}
function same(a: CodeNode, b: CodeNode): boolean {
  if (a.kind !== b.kind) return false;
  const ac = children(a), bc = children(b);
  return ac.length || bc.length ? ac.length === bc.length && ac.every((n, i) => same(n, bc[i]!)) : a.text === b.text;
}
function capture(name: string, nodes: CodeNode[], owner: CodeNode, captures: Captures, many = false): Captures | undefined {
  if (!name || name === '_') return captures;
  const previous = captures[name];
  if (previous && (previous.nodes.length !== nodes.length || !nodes.every((n, i) => same(n, previous.nodes[i]!)))) return undefined;
  const start = nodes[0]?.range[0] ?? owner.range[0];
  const end = nodes.at(-1)?.range[1] ?? start;
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(owner.text).slice(start - owner.range[0], end - owner.range[0]));
  return { ...captures, [name]: { many, nodes, range: [start, end], text } };
}
function structural(pattern: CodeNode, node: CodeNode, captures: Captures, strictness: Strictness = 'smart'): Captures | undefined {
  const meta = variable(pattern);
  if (meta) {
    // Single captures match named syntax nodes, never punctuation or keywords.
    if (node.trivia || node.kind === 'ERROR' || !node.named) return undefined;
    return capture(meta.name, [node], node, captures, meta.many);
  }
  if (strictness !== 'template' && pattern.kind !== node.kind) return undefined;
  const selected = (n: CodeNode) => {
    if (strictness === 'cst') return n.children.filter(c => c.kind !== 'Trivia');
    if (strictness === 'ast') return n.children.filter(named);
    if (strictness === 'relaxed' || strictness === 'signature') return n.children.filter(c => named(c) && !c.trivia);
    return n.children.filter(c => !c.trivia &&
      !((c.kind === 'JSXText' || c.kind === 'Text') && c.text.trim() === ''));
  };
  const patternChildren = selected(pattern), ns = selected(node);
  if (!patternChildren.length && !ns.length) return strictness === 'signature' || pattern.text === node.text ? captures : undefined;
  const punctuation = strictness === 'smart' || strictness === 'template';
  const significant = new Set(punctuation ? children(node) : ns);
  // A separator next to a variadic belongs to the sequence, which can be empty.
  // Keep trailing commas and array elisions as explicit pattern requirements.
  const ps = punctuation ? patternChildren.filter((p, i) => p.kind !== ',' ||
    !patternChildren[i - 1]?.named || !patternChildren[i + 1]?.named ||
    !(variable(patternChildren[i - 1]!)?.many || variable(patternChildren[i + 1]!)?.many)) : patternChildren;
  const failed: (Set<number> | undefined)[] = [];
  if (ps.some(p => variable(p)?.many)) {
    const names = ps.map(p => new Set([...walk(p)].map(n => variable(n)?.name).filter((name): name is string => name !== undefined && name !== '' && name !== '_')));
    const last = new Map<string, number>();
    names.forEach((group, i) => group.forEach(name => last.set(name, i)));
    let boundThrough = -1;
    names.forEach((group, i) => {
      // Position alone is sufficient only when the suffix cannot read a name
      // bound by this sequence's prefix, including inside nested patterns.
      if (boundThrough < i) failed[i] = new Set();
      group.forEach(name => { boundThrough = Math.max(boundThrough, last.get(name)!); });
    });
    failed[ps.length] = new Set();
  }
  function sequence(pi: number, ni: number, state: Captures): Captures | undefined {
    if (failed[pi]?.has(ni)) return undefined;
    const start = ni;
    if (punctuation && ps[pi]?.kind !== ',' &&
        ((pi < ps.length && variable(ps[pi]!)?.many) || (pi > 0 && variable(ps[pi - 1]!)?.many))) {
      while (ns[ni]?.kind === ',' && !significant.has(ns[ni]!)) ni++;
    }
    if (failed[pi]?.has(ni)) return undefined;
    if (pi === ps.length) {
      if (strictness === 'smart') while (ni < ns.length && !significant.has(ns[ni]!)) ni++;
      if (ni === ns.length) return state;
      failed[pi]?.add(start);
      failed[pi]?.add(ni);
      return undefined;
    }
    const p = ps[pi]!;
    const v = variable(p);
    if (v?.many) {
      // Reluctant matching permits fixed suffixes and multiple variadics.
      for (let end = ni; end <= ns.length; end++) {
        if (end > ni && !significant.has(ns[end - 1]!)) continue;
        if (failed[pi + 1]?.has(end)) continue;
        const next = capture(v.name, ns.slice(ni, end).filter(n => significant.has(n)), node, state, true);
        const result = next && sequence(pi + 1, end, next);
        if (result) return result;
      }
    } else if (ni < ns.length) {
      const next = structural(p, ns[ni]!, state, strictness);
      const result = next && sequence(pi + 1, ni + 1, next);
      if (result) return result;
      if (!next && strictness === 'smart' && !significant.has(ns[ni]!)) {
        const skipped = sequence(pi, ni + 1, state);
        if (skipped) return skipped;
      }
    }
    failed[pi]?.add(start);
    failed[pi]?.add(ni);
    return undefined;
  }
  return sequence(0, 0, captures);
}
function* ancestors(node: CodeNode): IterableIterator<CodeNode> {
  for (let current = node.parent; current; current = current.parent) yield current;
}
function* siblings(node: CodeNode, direction: 'previousSibling' | 'nextSibling'): IterableIterator<CodeNode> {
  for (let sibling = node[direction]; sibling; sibling = sibling[direction]) {
    if (sibling.kind !== 'Trivia') yield sibling;
  }
}
function fieldNode(node: CodeNode, field: string): CodeNode | undefined {
  const native = node.children.find(child => child.field === field);
  if (native) return native;
  const nodes = node.children.filter(named);
  switch (field) {
    case 'function': return node.kind === 'CallExpression' ? nodes[0] : undefined;
    case 'arguments': return nodes.find(n => n.kind === 'ArgList');
    case 'parameters': return nodes.find(n => n.kind === 'ParamList');
    case 'body': return nodes.find(n => n.kind === 'Block' || n.kind === 'ClassBody');
    case 'name': return nodes.find(n => n.kind === 'VariableDefinition' || n.kind === 'PropertyDefinition');
    case 'object': return node.kind === 'MemberExpression' ? nodes[0] : undefined;
    case 'property': return node.kind === 'MemberExpression' ? nodes.at(-1) : undefined;
    case 'key': return node.kind === 'Property' ? nodes[0] : undefined;
    case 'value': return node.kind === 'Property' || node.kind === 'VariableDeclaration' ? nodes.at(-1) : undefined;
    case 'left': return nodes[0];
    case 'right': return nodes.at(-1);
    case 'condition': return nodes.find(n => n.kind === 'ParenthesizedExpression');
    case 'consequence': return nodes[1];
    case 'alternative': return nodes[2];
    default: throw new Error(`invalid field: ${field}`);
  }
}
function named(node: CodeNode): boolean {
  return node.named && node.kind !== 'ERROR';
}
function compile(pattern: Pattern, language: Language, utils: Record<string, Pattern> = {}, stack: string[] = [], depth = 0): Predicate {
  if (depth > 64) throw new Error('rule nesting limit exceeded');
  const sub = (rule: Pattern) => compile(rule, language, utils, stack, depth + 1);
  if (typeof pattern === 'string') {
    const parsed = patternNode(pattern, language);
    return (node, state) => {
      const captures = structural(parsed, node, state.captures);
      return captures ? { ...state, captures } : undefined;
    };
  }
  const tests: Predicate[] = [];
  if (pattern.pattern !== undefined) {
    if (typeof pattern.pattern === 'string') tests.push(sub(pattern.pattern));
    else {
      const {context, selector, strictness = 'smart'} = pattern.pattern;
      const select = selector ? sub({kind: selector}) : undefined;
      const parsed = patternNode(context, language, select ? node => select(node, { captures: {} }) !== undefined : undefined);
      tests.push((node, state) => {
        const captures = structural(parsed, node, state.captures, strictness);
        return captures ? { ...state, captures } : undefined;
      });
    }
  }
  if (pattern.matches !== undefined) {
    const id = pattern.matches;
    if (!Object.hasOwn(utils, id)) throw new Error(`Undefined utility: ${id}`);
    if (stack.includes(id)) throw new Error(`Cyclic utility: ${id}`);
    tests.push(compile(utils[id]!, language, utils, [...stack, id], depth + 1));
  }
  if (pattern.nthChild !== undefined) {
    const nth = typeof pattern.nthChild === 'object' ? pattern.nthChild : {position: pattern.nthChild};
    const source = String(nth.position).replaceAll(/\s/g, '').toLowerCase();
    const expression = source === 'odd' ? '2n+1' : source === 'even' ? '2n' : source;
    const parts = /^([+-]?\d*)n(?:([+-]\d+))?$/.exec(expression);
    const step = parts ? Number(parts[1] === '' || parts[1] === '+' ? 1 : parts[1] === '-' ? -1 : parts[1]) : 0;
    const offset = parts ? Number(parts[2] ?? 0) : Number(expression);
    if (!parts && !/^[+]?\d+$/.test(expression)) throw new Error('invalid nthChild');
    const of = nth.ofRule && sub(nth.ofRule);
    tests.push((node, state) => {
      const siblings = (node.parent?.children ?? []).filter(n => named(n) && (!of || of(n, { captures: {} })));
      if (nth.reverse) siblings.reverse();
      const index = siblings.indexOf(node) + 1;
      if (!index) return undefined;
      const delta = index - offset;
      return (step ? delta / step >= 0 && delta % step === 0 : delta === 0) ? state : undefined;
    });
  }
  if (pattern.range !== undefined) {
    const range = pattern.range;
    tests.push((node, state) => {
      if (node.start.line !== range.start.line || node.end.line !== range.end.line) return undefined;
      let root = node;
      while (root.parent) root = root.parent;
      const lines = root.text.split('\n');
      const column = (position: Position) => Array.from(new TextDecoder().decode(new TextEncoder().encode(lines[position.line] ?? '').slice(0, position.column))).length;
      return (range.start.column === undefined || range.start.column === column(node.start)) &&
        (range.end.column === undefined || range.end.column === column(node.end)) ? state : undefined;
    });
  }
  if (pattern.kind !== undefined) {
    const kind = pattern.kind;
    const alias = ['typescript', 'tsx', 'javascript', 'jsx'].includes(language) ? kindAliases.get(kind) : undefined;
    tests.push((node, state) => {
      if (node.kind === kind) return state;
      if (node.kind !== alias) return undefined;
      if (alias === 'FunctionDeclaration' || alias === 'FunctionExpression') {
        const generator = node.children.some(child => child.kind === 'Star');
        if (generator !== kind.startsWith('generator_')) return undefined;
      }
      if (alias === 'ParamList' && node.children[0]?.kind !== '(') return undefined;
      if (alias === 'VariableDeclaration') {
        const keyword = node.children[0]?.kind;
        if (kind === 'variable_declaration' ? keyword !== 'var' : keyword !== 'let' && keyword !== 'const') return undefined;
      }
      return state;
    });
  }
  if (pattern.regex !== undefined) {
    const regex = new RegExp(pattern.regex, 'u');
    tests.push((node, state) => regex.test(node.text) ? state : undefined);
  }
  for (const rule of pattern.all ?? []) tests.push(sub(rule));
  if (pattern.any !== undefined) {
    const alternatives = pattern.any.map(rule => sub(rule));
    tests.push((node, state) => {
      for (const test of alternatives) { const result = test(node, state); if (result) return result; }
      return undefined;
    });
  }
  if (pattern.not !== undefined) {
    const negative = sub(pattern.not);
    tests.push((node, state) => negative(node, state) ? undefined : state);
  }
  for (const relation of ['inside', 'has', 'follows', 'precedes'] as const) {
    const rule = pattern[relation];
    if (rule === undefined) continue;
    const test = sub(rule);
    const stop = typeof rule === 'string' ? 'neighbor' : rule.stopBy ?? 'neighbor';
    const boundary = typeof stop === 'object' ? sub(stop) : undefined;
    const field = typeof rule === 'string' ? undefined : rule.field;
    tests.push((node, state) => {
      if (relation === 'has') {
        const fieldChild = field ? fieldNode(node, field) : undefined;
        const pending = field ? (fieldChild ? [fieldChild] : []) : [...node.children].reverse();
        while (pending.length) {
          const relative = pending.pop()!;
          if (relative.kind === 'Trivia') continue;
          const result = test(relative, state);
          if (result) return { ...result, secondary: [...(result.secondary ?? []), relative] };
          if (stop !== 'neighbor' && !boundary?.(relative, { captures: {} })) pending.push(...[...relative.children].reverse());
        }
      } else {
        const relatives = relation === 'inside' ? ancestors(node) : siblings(node, relation === 'follows' ? 'previousSibling' : 'nextSibling');
        let child = node;
        for (const relative of relatives) {
          const result = (!field || fieldNode(relative, field) === child) && test(relative, state);
          if (result) return { ...result, secondary: [...(result.secondary ?? []), relative] };
          if (stop === 'neighbor' || boundary?.(relative, { captures: {} })) break;
          child = relative;
        }
      }
      return undefined;
    });
  }
  return (node, state) => {
    let result: MatchState | undefined = state;
    for (const test of tests) { result = test(node, result); if (!result) return undefined; }
    return result;
  };
}
/** Match one node. Captures use names without dollar prefixes. */
export function matchPattern(node: CodeNode, pattern: Pattern, utils: Record<string, Pattern> = {}): Match | undefined {
  const state = compile(pattern, node.language, utils)(node, { captures: {} });
  return state ? { node, ...state } : undefined;
}
/** Yield matches in source order. Closing the iterator stops matching and releases its state. */
export function* iterateMatches(tree: CodeTree | CodeNode, pattern: Pattern, utils: Record<string, Pattern> = {}): IterableIterator<Match> {
  const root = 'root' in tree ? tree.root : tree;
  const test = compile(pattern, root.language, utils);
  for (const node of walk(root)) {
    if (node.trivia || node.kind === 'ERROR') continue;
    const state = test(node, { captures: {} });
    if (state) yield { node, ...state };
  }
}
/** Collect all matches in source order, compiling the pattern once per search. */
export function findMatches(tree: CodeTree | CodeNode, pattern: Pattern, utils: Record<string, Pattern> = {}): Match[] {
  return Array.from(iterateMatches(tree, pattern, utils));
}
