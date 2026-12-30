import { parseCode, walk, type CodeNode, type Language } from './tree.js';

interface Variable { name: string; many: boolean }
const preparedVariables = new WeakMap<CodeNode, Variable>();
function parseVariable(text: string): Variable | undefined {
  const match = /^(\$\$\$|\$)([A-Z_][A-Z_0-9]*)?$/.exec(text);
  if (!match || (match[1] === '$' && !match[2])) return undefined;
  return { name: match[2] ?? '', many: match[1] === '$$$' };
}
export function variable(node: CodeNode): Variable | undefined {
  const prepared = preparedVariables.get(node);
  if (prepared) return prepared;
  if (!['typescript', 'tsx', 'javascript', 'jsx', 'yaml', 'html'].includes(node.language)) return undefined;
  let text = node.text.trim();
  if (node.kind === 'ExpressionStatement' && text.endsWith(';')) text = text.slice(0, -1).trimEnd();
  return parseVariable(text);
}

/** Give grammars without dollar identifiers valid placeholder tokens. Strings stay literal. */
function prepare(pattern: string, language: Language): { source: string; markers: Map<string, Variable> } {
  const markers = new Map<string, Variable>();
  if (['typescript', 'tsx', 'javascript', 'jsx', 'yaml', 'html'].includes(language)) return { source: pattern, markers };
  let prefix = '__ast_capture_';
  while (pattern.includes(prefix)) prefix += '_';
  let source = '', quote = '', escaped = false, comment = false, previous = '';
  const containers: string[] = [];
  for (let i = 0; i < pattern.length;) {
    const char = pattern[i]!;
    if (comment) {
      source += char; i++;
      if (char === '*' && pattern[i] === '/') { source += '/'; i++; comment = false; }
      continue;
    }
    if (quote) {
      source += char; i++;
      if (char === quote && !escaped) quote = '';
      escaped = char === '\\' && !escaped;
      previous = 'string';
      continue;
    }
    if (char === '"' || (char === "'" && language !== 'json') || char === '`') { quote = char; source += char; i++; continue; }
    if (char === '/' && pattern[i + 1] === '*' && language === 'css') { comment = true; source += '/*'; i += 2; continue; }
    if (char === '$') {
      const token = /^(?:\$\$\$|\$)[A-Z_][A-Z_0-9]*|^\$\$\$/.exec(pattern.slice(i))?.[0];
      if (token) {
        const value = parseVariable(token)!;
        const placeholder = `${prefix}${markers.size}__`;
        let replacement = language === 'json' ? JSON.stringify(placeholder) : placeholder;
        markers.set(replacement, value);
        const next = pattern.slice(i + token.length).trimStart()[0];
        if (language === 'json' && containers.at(-1) === '{' && (previous === '{' || previous === ',') && next !== ':') {
          replacement += ':null';
          markers.set(replacement, value);
        }
        source += replacement; i += token.length; previous = 'value'; continue;
      }
    }
    if (char === '{' || char === '[') containers.push(char);
    if (char === '}' || char === ']') containers.pop();
    if (char.trim()) previous = char;
    source += char; i++;
  }
  return { source, markers };
}
const wrappers = new Set(['Script', 'JsonText', 'Stream', 'Document', 'ExpressionStatement', 'BlockMapping', 'StyleSheet',
  'expression_statement', 'global_statement', 'declarations', 'top_splice', 'body', 'section']);
export function patternNode(pattern: string, language: Language, selector?: (node: CodeNode) => boolean): CodeNode {
  const { source, markers } = prepare(pattern, language);
  let tree = parseCode(language === 'c' && !source.trimEnd().endsWith(';') ? source + ';' :
    language === 'php' && !source.includes('<?') ? '<?php ' + source + (source.trimEnd().endsWith(';') ? '' : ';') : source, language);
  // Rust requires a terminator for bare expressions such as identifiers and literals.
  if (language === 'rust' && tree.errors.length && !source.trimEnd().endsWith(';')) {
    tree = parseCode(source + '\n;', language);
  }
  let selected: CodeNode | undefined;
  // These grammars interpret a standalone call as a declaration or an error.
  if ((language === 'solidity' && tree.errors.length) || (language === 'dart' && tree.root.children.filter(n => !n.trivia && !(n.kind === 'ERROR' && !n.text)).length === 1 && tree.root.children.some(n => n.kind === 'function_signature'))) {
    tree = parseCode(`${language === 'dart' ? 'void' : 'function'} astPattern() { ${source}${source.trimEnd().endsWith(';') ? '' : ';'} }`, language);
    selected = [...tree.walk()].find(node => node.kind === 'expression_statement');
  }
  if (language === 'json' && tree.errors.length) {
    tree = parseCode(`{${source}}`, language);
    selected = [...tree.walk()].find(n => n.kind === 'Property');
  }
  if (language === 'css' && tree.errors.length) {
    tree = parseCode(`x{${source}}`, language);
    selected = [...tree.walk()].find(n => n.kind === 'Declaration');
  }

  for (const node of tree.walk()) {
    const meta = markers.get(node.text);
    if (meta) preparedVariables.set(node, meta);
  }
  if (selector) {
    const selected = [...tree.walk()].find(selector);
    if (!selected) throw new Error('Pattern selector did not match');
    return selected;
  }
  // A bare terminator selects the token, not its empty-statement wrapper.
  if (source.trim() === ';') selected = [...tree.walk()].find(node => node.kind === ';');
  let result = selected ?? tree.root;
  while (result === tree.root || wrappers.has(result.kind)) {
    // An explicit terminator belongs to the statement's match and rewrite span.
    if ((result.kind === 'ExpressionStatement'
        || ((language === 'c' || language === 'rust') && result.kind === 'expression_statement')) && tree.source === source
        && result.children.some(node => node.kind === ';')) break;
    const significant = result.children.filter(n => !n.trivia && n.kind !== ';' && n.kind !== 'php_tag' && !(n.kind === 'ERROR' && !n.text));
    if (significant.length !== 1) break;
    result = significant[0]!;
  }
  if ([...walk(result)].some(node => node.kind === 'ERROR'))
    throw new Error(`Invalid ${language} pattern: ${pattern}`);
  return result;
}
