import { keywordNames } from './command-resolution.js';
import type { Command, Script, Word, Redirection } from './parse.js';
import { joinValues, sliceValue, type Value } from './value.js';

/** Render parsed definitions without evaluating words or opening redirections. */
export function formatShell(target: { word: Word; observation: true } | { name: Value | null; body: number; substitution?: true } | { script: number; list: number; command?: number; lastpipe?: true; observation?: true | number }, program: Script[], work: (amount: number) => void, lines?: Map<Command | Extract<Redirection, { document: Value }>, { line: number; endLine: number }>): Value {
  const name = 'word' in target ? null : 'script' in target ? undefined : target.name;
  const job = name === undefined;
  const output: Value[] = [];
  let first = name === null && !('substitution' in target && target.substitution);
  let line = 1, functionDepth = 0;
  let documents: Extract<Redirection, { document: Value }>[] = [];
  const put = (value: Value): void => { work(value.length + 1); output.push(value); if (lines) for (let index = 0; index < value.length; index++) if (value[index] === '\n' || value[index] === 10) line++; };
  const spelling = (parts: (Value | { script: number; operator?: "<" | ">" })[], trim = false): void => {
    for (let part of parts) {
      if (typeof part === 'object' && !Array.isArray(part)) {
        const pending = documents;
        documents = [];
        try {
          put((part.operator ?? '$') + '(');
          if (program[part.script]!.lists[0]?.commands[0]?.kind === 'subshell') put(' ');
          if ('observation' in target) put(formatShell({ name: null, body: part.script, substitution: true }, program, work, lines));
          else script(part.script, '', false, true);
          if (documents.length) newline('', false);
          put(')'); trim = false;
        } finally { documents = pending; }
      } else {
        if (trim) {
          let start = 0;
          while (start < part.length && ' \t\r\n'.includes(typeof part === 'string' ? part[start]! : String.fromCharCode(part[start]!))) start++;
          part = sliceValue(part, start); if (part.length) trim = false;
        }
        put(part);
      }
    }
    if (trim) put('1');
  };
  const word = (value: Word): void => { spelling(value.spelling ?? [value.plain ?? "''"]); };
  const newline = (indent: string, blank = true): void => {
    if (job && documents.length === 0) { if (output.at(-1)?.at(-1) !== ' ') put(' '); return; }
    if (first) { first = false; put(' '); return; }
    put('\n');
    for (const document of documents) { put(document.document); lines?.set(document, { line, endLine: line }); put(document.delimiter); put('\n'); }
    if (documents.length && blank) put('\n');
    documents.length = 0;
    put(name === null && !('substitution' in target && target.substitution) && indent ? ' ' : indent);
  };
  function script(id: number, indent: string, terminate = false, separators = false): void {
    const lists = program[id]!.lists;
    for (let index = 0; index < lists.length; index++) {
      if (index) { if (separators && !lists[index - 1]!.newline && !documents.length) put(' '); else newline(indent); }
      const list = lists[index]!;
      for (let entry = 0; entry < list.commands.length; entry++) {
        if (entry) {
          put(' ' + list.operators[entry - 1] + ' ');
          if (documents.length) newline(' ', false);
        }
        command(list.commands[entry]!, indent);
      }
      if (list.background) put(' &');
      else if (!documents.length && (terminate || index < lists.length - 1 && (!separators || !list.newline))) put(';');
    }
  }
  function command(value: Command, indent: string): void {
    work(1);
    const startLine = line;
    const nested = indent + '    ';
    if (value.negate) put('! ');
    const observation = 'observation' in target ? target.observation : undefined;
    switch (value.kind) {
      case 'simple':
        value.words.forEach((entry, index) => { if (index) put(' '); word(entry); });
        break;
      case 'arithmetic-command': put('(('); word(value.expression); put('))'); break;
      case 'conditional': {
        const condition = (index: number, priority: number): void => {
          work(1);
          const node = value.nodes[index]!;
          const rank = node.kind === 'or' ? 1 : node.kind === 'and' ? 2 : node.kind === 'not' ? 3 : 4;
          const parentheses = node.parentheses ?? Number(rank < priority);
          for (let count = 0; count < parentheses; count++) put('( ');
          if (node.kind === 'test') {
            if (node.words.length === 1) { put(node.operator + ' '); word(value.words[node.words[0]!]!); }
            else { word(value.words[node.words[0]!]!); put(' ' + node.operator + ' '); word(value.words[node.words[1]!]!); }
          } else if (node.kind === 'not') { put('! '); condition(node.operand, rank); }
          else { condition(node.left, rank); put(node.kind === 'and' ? ' && ' : ' || '); condition(node.right, rank); }
          for (let count = 0; count < parentheses; count++) put(' )');
        };
        put('[[ '); condition(value.root, 0); put(' ]]'); break;
      }
      case 'time': put(value.portable ? 'time -p ' : 'time '); script(value.body, indent, false, true); break;
      case 'group':
        if ('substitution' in target && target.substitution && !functionDepth) { put('{ '); script(value.body, indent, true, true); put(' }'); }
        else { put('{ '); newline(nested); script(value.body, nested, job); newline(indent); put('}'); }
        break;
      case 'subshell': put('( '); script(value.body, indent, false, 'substitution' in target && target.substitution && !functionDepth); put(' )'); break;
      case 'coproc':
        put('coproc ');
        if (value.words.length) word(value.words[0]!); else put('COPROC');
        put(' '); script(value.body, indent); break;
      case 'pipeline':
        value.stages.forEach((stage, index) => {
          if (index) {
            if (documents.length) { put(' |'); newline('  ', false); }
            else put(' | ');
          }
          script(stage, indent);
        });
        break;
      case 'function':
        put('function '); put(value.name); put(' () '); newline(indent);
        definition(program[value.body]!.functionBody!, indent);
        break;
      case 'if': {
        value.branches.forEach((branch, index) => {
          const current = indent + '    '.repeat(index);
          if (index) { newline(indent + '    '.repeat(index - 1)); put('else'); newline(current); }
          put('if '); script(branch.condition, current, true);
          if (documents.length) newline('', false);
          put(' then'); newline(current + '    '); script(branch.body, current + '    ', true);
        });
        const current = indent + '    '.repeat(value.branches.length - 1);
        if (value.otherwise !== null) { newline(current); put('else'); newline(current + '    '); script(value.otherwise, current + '    ', true); }
        for (let index = value.branches.length - 1; index >= 0; index--) { newline(indent + '    '.repeat(index)); put(index ? 'fi;' : 'fi'); }
        break;
      }
      case 'while': case 'until':
        put(value.kind + ' '); script(value.condition, indent, true);
        if (documents.length) newline('', false);
        put(' do');
        newline(nested); script(value.body, nested, true); newline(indent); put('done'); break;
      case 'for': case 'select': case 'arithmetic-for':
        if (value.kind !== 'arithmetic-for') {
          put(joinValues([value.kind, ' ', value.name]));
          if (value.words) { put(value.words.length ? ' in' : ' in '); value.words.forEach(entry => { put(' '); word(entry); }); }
          else put(' in "$@"');
          if (observation !== undefined) break;
          put(';');
        } else {
          if (typeof observation === 'number') { put('(('); spelling(value.expressions[observation]!.spelling ?? [], true); put('))'); break; }
          put('for (('); value.expressions.forEach((entry, index) => {
            if (index) put('; ');
            spelling(entry.spelling ?? [], true);
          }); put('))');
        }
        newline(indent); put('do'); newline(nested); script(value.body, nested, true); newline(indent); put('done'); break;
      case 'case':
        put('case '); word(value.words[0]!); put(' in ');
        if (observation !== undefined) break;
        for (const clause of value.clauses) {
          newline(nested);
          clause.patterns.forEach((entry, index) => { if (index) put(' | '); word(value.words[entry]!); }); put(')');
          newline(program[clause.body]!.lists.length ? nested + '    ' : ''); script(clause.body, nested + '    ');
          newline(nested); put(clause.ending);
        }
        newline(indent); put('esac'); break;
    }
    for (const redirect of value.redirects) {
      if (redirect.operatorSpelling === '') continue;
      put(' ');
      if (redirect.variable) { put('{'); put(redirect.variable); put('}'); }
      else if (redirect.operator === '>&' || redirect.operator === '<&' || redirect.fd !== (redirect.operator.startsWith('<') ? 0 : 1)) put(String(redirect.fd));
      put(redirect.operatorSpelling ?? (redirect.operator === '<&' && redirect.word.plain === '-' ? '>&' : redirect.operator));
      if ('document' in redirect) { spelling(redirect.spelling); documents.push(redirect); }
      else {
        if (redirect.operator !== '>&' && redirect.operator !== '<&') put(' ');
        word(redirect.word);
      }
    }
    lines?.set(value, { line: startLine, endLine: line });
  }
  function definition(value: Command, indent: string): void {
    functionDepth++;
    if (value.kind === 'group') command(value, indent);
    else { put('{ '); newline(indent + '    '); command(value, indent + '    '); newline(indent); put('}'); }
    functionDepth--;
  }
  if ('word' in target) word(target.word);
  else if ('substitution' in target && target.substitution) { script(target.body, '', false, true); if (documents.length) newline('', false); }
  else if (!('script' in target)) {
    if (name === null) put('() '); else { if (typeof name === 'string' && keywordNames.has(name)) put('function '); put(name!); put(' () '); newline(''); }
    definition(program[target.body]!.functionBody!, '');
    if (name !== null || documents.length) newline('', name !== null);
  } else {
    const list = program[target.script]!.lists[target.list]!;
    const commands = target.command === undefined ? list.commands : [list.commands[target.command]!];
    commands.forEach((entry, index) => {
      if (index) put(' ' + list.operators[index - 1] + ' ');
      if (target.lastpipe && entry.kind === 'pipeline') entry = { ...entry, stages: entry.stages.slice(0, -1) };
      command(commands.length === 1 && entry.negate ? { ...entry, negate: false } : entry, '');
    });
    if (documents.length) newline('', false);
  }
  return joinValues(output);
}
