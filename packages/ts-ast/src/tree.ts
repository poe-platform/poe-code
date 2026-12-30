import type { Parser, SyntaxNode } from '@lezer/common';
import { parser as javascript } from '@lezer/javascript';
import { parser as json } from '@lezer/json';
import { parser as yaml } from '@lezer/yaml';
import { parser as html } from '@lezer/html';
import { parser as css } from '@lezer/css';
import { parse as parseTreeSitter, type SyntaxNode as TreeSitterNode } from '#parsers';

export type Language = 'typescript' | 'tsx' | 'javascript' | 'jsx' | 'json' | 'yaml' | 'html' | 'css'
  | 'bash' | 'c' | 'cpp' | 'csharp' | 'dart' | 'elixir' | 'go' | 'haskell' | 'hcl'
  | 'java' | 'kotlin' | 'lua' | 'markdown' | 'nix' | 'php' | 'python' | 'ruby' | 'rust'
  | 'scala' | 'solidity' | 'swift';
export interface Position { line: number; column: number }
export interface CodeNode {
  kind: string;
  /** Half-open UTF-8 byte offsets. */
  range: [number, number];
  /** Zero-based line and UTF-8 byte column. */
  start: Position;
  end: Position;
  text: string;
  children: CodeNode[];
  parent?: CodeNode;
  previousSibling?: CodeNode;
  nextSibling?: CodeNode;
  trivia: boolean;
  named: boolean;
  field?: string;
  language: Language;
}
export interface CodeTree {
  source: string;
  language: Language;
  root: CodeNode;
  errors: CodeNode[];
  walk(): IterableIterator<CodeNode>;
}
const parsers: Partial<Record<Language, Parser>> = {
  typescript: javascript.configure({ dialect: 'ts' }),
  tsx: javascript.configure({ dialect: 'ts jsx' }),
  javascript, jsx: javascript.configure({ dialect: 'jsx' }), json, yaml, html, css
};
const extensions: Record<string, Language> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', typescript: 'typescript',
  tsx: 'tsx', jsx: 'jsx', js: 'javascript', mjs: 'javascript', cjs: 'javascript', javascript: 'javascript',
  json: 'json', yaml: 'yaml', yml: 'yaml', html: 'html', htm: 'html', css: 'css',
  bash: 'bash', sh: 'bash', bashrc: 'bash', bash_profile: 'bash',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', 'c++': 'cpp', hpp: 'cpp', hxx: 'cpp', hh: 'cpp',
  cs: 'csharp', csharp: 'csharp', dart: 'dart', ex: 'elixir', exs: 'elixir', elixir: 'elixir',
  go: 'go', golang: 'go', hs: 'haskell', haskell: 'haskell', hcl: 'hcl', tf: 'hcl', tfvars: 'hcl',
  java: 'java', kt: 'kotlin', kts: 'kotlin', kotlin: 'kotlin', lua: 'lua', md: 'markdown', markdown: 'markdown',
  nix: 'nix', php: 'php', py: 'python', pyi: 'python', python: 'python', rb: 'ruby', ruby: 'ruby',
  rs: 'rust', rust: 'rust', scala: 'scala', sc: 'scala', sol: 'solidity', solidity: 'solidity', swift: 'swift'
};
export function languageFor(filenameOrLanguage: string): Language {
  const suffix = filenameOrLanguage.toLowerCase().split('.').at(-1)!;
  const language = extensions[suffix];
  if (!language) throw new Error(`Unsupported language: ${filenameOrLanguage}`);
  return language;
}
export function* walk(node: CodeNode): IterableIterator<CodeNode> {
  const stack = [node];
  while (stack.length) {
    const current = stack.pop()!;
    yield current;
    for (let i = current.children.length - 1; i >= 0; i--) stack.push(current.children[i]!);
  }
}

/** Parse without I/O. Recovery nodes are retained and listed in errors. */
export function parseCode(source: string, filenameOrLanguage = 'typescript'): CodeTree {
  const language = languageFor(filenameOrLanguage);
  const bytes: number[] = [];
  const positions: Position[] = [];
  let offset = 0, byte = 0, line = 0, column = 0;
  for (const char of source) {
    const codePoint = char.codePointAt(0)!;
    const width = codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    for (let j = 0; j < char.length; j++) {
      bytes[offset + j] = byte;
      positions[offset + j] = { line, column };
    }
    offset += char.length;
    byte += width;
    if (char === '\n' || (char === '\r' && source[offset] !== '\n')) { line++; column = 0; }
    else column += width;
  }
  bytes[offset] = byte;
  positions[offset] = { line, column };
  const errors: CodeNode[] = [];
  function node(kind: string, from: number, to: number, trivia = false): CodeNode {
    return { kind, range: [bytes[from]!, bytes[to]!], start: positions[from]!, end: positions[to]!,
      text: source.slice(from, to), children: [], trivia, named: false, language };
  }
  function convert(raw: SyntaxNode | TreeSitterNode): CodeNode {
    const lezer = 'from' in raw;
    const kind = lezer ? raw.name : raw.type;
    const from = lezer ? raw.from : raw.startIndex;
    const to = lezer ? raw.to : raw.endIndex;
    const error = lezer ? raw.type.isError : raw.isError || raw.isMissing;
    const result = node(error ? 'ERROR' : kind, from, to, kind.toLowerCase().includes('comment'));
    result.named = lezer ? kind[0]! >= 'A' && kind[0]! <= 'Z' : raw.isNamed;
    if (error) errors.push(result);
    let end = from, childIndex = 0;
    // Tree-sitter sibling traversal skips zero-width missing nodes.
    for (let child = lezer ? raw.firstChild : raw.child(0); child; child = lezer ? child.nextSibling : raw.child(childIndex)) {
      const start = 'from' in child ? child.from : child.startIndex;
      if (start > end) result.children.push(node('Trivia', end, start, true));
      const converted = convert(child);
      const field = !lezer ? raw.fieldNameForChild(childIndex) : null;
      if (field) converted.field = field;
      childIndex++;
      result.children.push(converted);
      // Lezer exposes spread operators and operands as siblings in expression lists.
      // Keep the complete expression (including intervening trivia) as one capture.
      if (lezer && (kind === 'ArgList' || kind === 'ArrayExpression')
          && converted.named && !converted.trivia && converted.kind !== 'ERROR' && converted.kind !== 'Spread') {
        let index = result.children.length - 2;
        while (result.children[index]?.trivia) index--;
        const operator = result.children[index];
        if (operator?.kind === 'Spread') {
          const children = result.children.splice(index);
          const spread: CodeNode = { ...operator, kind: 'SpreadExpression',
            range: [operator.range[0], converted.range[1]], end: converted.end,
            text: children.map(n => n.text).join(''), children };
          children.forEach((child, i) => {
            child.parent = spread;
            if (i > 0) child.previousSibling = children[i - 1]!;
            if (i + 1 < children.length) child.nextSibling = children[i + 1]!;
          });
          result.children.push(spread);
        }
      }
      end = 'to' in child ? child.to : child.endIndex;
    }
    if (result.children.length && end < to) result.children.push(node('Trivia', end, to, true));
    result.children.forEach((child, i) => {
      child.parent = result;
      if (i > 0) child.previousSibling = result.children[i - 1]!;
      if (i + 1 < result.children.length) child.nextSibling = result.children[i + 1]!;
    });
    return result;
  }
  const parser = parsers[language];
  const native = parser ? undefined : parseTreeSitter(source, language);
  try {
    const root = convert(native ? native.rootNode : parser!.parse(source).topNode);
    // Tree-sitter roots can omit leading/trailing whitespace. Keep the public tree lossless.
    if (root.range[0] > 0) root.children.unshift(node('Trivia', 0, native!.rootNode.startIndex, true));
    if (root.range[1] < byte) root.children.push(node('Trivia', native!.rootNode.endIndex, source.length, true));
    root.text = source;
    root.range = [0, byte];
    root.start = positions[0]!;
    root.end = positions[offset]!;
    root.children.forEach((child, i) => {
      child.parent = root;
      if (i > 0) child.previousSibling = root.children[i - 1]!;
      if (i + 1 < root.children.length) child.nextSibling = root.children[i + 1]!;
    });
    return { source, language, root, errors, walk: () => walk(root) };
  } finally {
    native?.delete();
  }
}
