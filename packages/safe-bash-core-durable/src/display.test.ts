import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from './parse.js';
import { formatShell } from './display.js';
import { valueBytes } from './value.js';

test('function definitions print all supported compound commands with reusable native layout', () => {
  const fixtures = [
    [':', '    :'],
    ['echo \'space value\' "$x"; :', '    echo \'space value\' "$x";\n    :'],
    ['if :; then echo yes; else echo no; fi', '    if :; then\n        echo yes;\n    else\n        echo no;\n    fi'],
    ['for x in a b; do echo $x; done', '    for x in a b;\n    do\n        echo $x;\n    done'],
    ['while :; do :; done', '    while :; do\n        :;\n    done'],
    ['until :; do :; done', '    until :; do\n        :;\n    done'],
    ['for ((i=0;i<2;i++)); do :; done', '    for ((i=0; i<2; i++))\n    do\n        :;\n    done'],
    ['case $x in a|b) echo one;; c) :;& *) :;;& esac', '    case $x in \n        a | b)\n            echo one\n        ;;\n        c)\n            :\n        ;&\n        *)\n            :\n        ;;&\n    esac'],
    ['{ :; }', '    { \n        :\n    }'],
    ['( :; echo x )', '    ( :;\n    echo x )'],
    ['echo a |& echo b', '    echo a 2>&1 | echo b'],
    ['echo a >x 2>&1', '    echo a > x 2>&1'],
    ['[[ x ]]', '    [[ -n x ]]'],
    ['[[ (( x )) ]]', '    [[ ( ( -n x ) ) ]]'],
    ['[[ x = y && ! ( a != b || -n c ) ]]', '    [[ x = y && ! ( a != b || -n c ) ]]'],
    ['((i++))', '    ((i++))'],
    ['a=(one two); :', '    a=(one two);\n    :'],
    ['g() { :; }; g', '    function g () \n    { \n        :\n    };\n    g'],
    ['g() ( : )', '    function g () \n    { \n        ( : )\n    }'],
    ['for i in; do :; done', '    for i in ;\n    do\n        :;\n    done'],
    ['for x; do :; done', '    for x in "$@";\n    do\n        :;\n    done'],
    ['for ((;;)); do :; done', '    for ((1; 1; 1))\n    do\n        :;\n    done'],
    ['echo a &>f', '    echo a &> f'],
    ['echo a 2>&1 >&2 <&0', '    echo a 2>&1 1>&2 0<&0'],
    ['echo $(  echo one\n  echo two )', '    echo $(echo one\necho two)'],
    ['echo $(echo x&&echo y)', '    echo $(echo x && echo y)'],
    ['echo $(if :;then echo one;else echo two;fi)', '    echo $(if :; then\n    echo one;\nelse\n    echo two;\nfi)'],
    ['echo >&- <&-', '    echo 1>&- 0>&-'],
    ['if :; then :; elif :; then :; fi', '    if :; then\n        :;\n    else\n        if :; then\n            :;\n        fi;\n    fi'],
  ];
  for (const [source, output] of fixtures) {
    const program = parse('f() { ' + source + '; }'), definition = program[0]!.lists[0]!.commands[0]!;
    assert.equal(definition.kind, 'function'); if (definition.kind !== 'function') throw new Error('Expected function');
    const rendered = formatShell({ name: 'f', body: definition.body }, program, () => {});
    assert.equal(rendered, 'f () \n{ \n' + output + '\n}\n', source);
    assert.doesNotThrow(() => parse(rendered));
  }
});

test('function output retains body wrappers, redirects, document boundaries and word quoting', () => {
  const fixtures = [
    ['f() ( : )', 'f () \n{ \n    ( : )\n}\n'],
    ['f() { :; } >out', 'f () \n{ \n    :\n} > out\n'],
    ["f() { cat <<'END'\nhello $x\nEND\n}", "f () \n{ \n    cat <<'END'\nhello $x\nEND\n\n}\n"],
    ["f() { echo $'hello' a\\\nb; }", "f () \n{ \n    echo 'hello' ab\n}\n"],
    ["f() { echo \"${x:-$'hello'}\"; }", 'f () \n{ \n    echo "${x:-hello}"\n}\n'],
    ['f() { echo `echo a\\\nb`; }', 'f () \n{ \n    echo `echo ab`\n}\n'],
    ['f() { cat <<END\nx\nEND\necho done; }', 'f () \n{ \n    cat <<END\nx\nEND\n\n    echo done\n}\n'],
    ['f() { cat <<END | cat\nx\nEND\n}', 'f () \n{ \n    cat <<END |\nx\nEND\n  cat\n}\n'],
    ['f() { cat <<END && echo ok\nx\nEND\n}', 'f () \n{ \n    cat <<END && \nx\nEND\n echo ok\n}\n'],
    ['f() { if cat <<END\nx\nEND\nthen :; fi; }', 'f () \n{ \n    if cat <<END\nx\nEND\n then\n        :;\n    fi\n}\n'],
    ["f() { cat <<$'END'\nvalue\nEND\n}", "f () \n{ \n    cat <<'END'\nvalue\nEND\n\n}\n"],
    ['f() { cat <<END >$(echo /path)\nx\nEND\n}', 'f () \n{ \n    cat <<END > $(echo /path)\nx\nEND\n\n}\n'],
  ];
  for (const [source, output] of fixtures) {
    const program = parse(source!), definition = program[0]!.lists[0]!.commands[0]!;
    if (definition.kind !== 'function') throw new Error('Expected function');
    const rendered = formatShell({ name: 'f', body: definition.body }, program, () => {});
    assert.equal(rendered, output, source); assert.doesNotThrow(() => parse(rendered));
  }
  const source = Array.from(Buffer.concat([Buffer.from("f() { echo '"), Buffer.of(255), Buffer.from("'; }")]));
  const program = parse(source), definition = program[0]!.lists[0]!.commands[0]!;
  if (definition.kind !== 'function') throw new Error('Expected function');
  assert.deepEqual(valueBytes(formatShell({ name: 'f', body: definition.body }, program, () => {})), Uint8Array.from(Buffer.concat([Buffer.from("f () \n{ \n    echo '"), Buffer.of(255), Buffer.from("'\n}\n")])));
  assert.throws(() => formatShell({ name: 'f', body: definition.body }, program, () => { throw new Error('Budget exceeded'); }), /Budget exceeded/);
});
