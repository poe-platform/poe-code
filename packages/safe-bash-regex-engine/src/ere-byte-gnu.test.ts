import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileEreBytes } from './ere/syntax.js';
import { matchEreBytes } from './ere/matcher.js';
import { EreLedger } from './ere/limits.js';
import { EreSyntaxError } from './ere/errors.js';

// Recorded GNU Bash 5.2 results in C.UTF-8; no native process is run by tests.
const fixtures = [
  {"pattern": "(a(b)?)+", "subject": "aba", "status": 0, "values": [[97, 98, 97], [97], [98]]},
  {"pattern": "(a(b?))+", "subject": "aba", "status": 0, "values": [[97, 98, 97], [97], []]},
  {"pattern": "((a)|(b))+", "subject": "ab", "status": 0, "values": [[97, 98], [98], [97], [98]]},
  {"pattern": "((a(b)?)c)+", "subject": "abcac", "status": 0, "values": [[97, 98, 99, 97, 99], [97, 99], [97], [98]]},
  {"pattern": "(a|aa)(a?)", "subject": "aa", "status": 0, "values": [[97, 97], [97], [97]]},
  {"pattern": "(a*)(a*)", "subject": "aaa", "status": 0, "values": [[97, 97, 97], [97, 97, 97], []]},
  {"pattern": "(a|aa)*", "subject": "aa", "status": 0, "values": [[97, 97], [97]]},
  {"pattern": "(a|aa)+", "subject": "aaa", "status": 0, "values": [[97, 97, 97], [97]]},
  {"pattern": "(a?)*", "subject": "a", "status": 0, "values": [[97], [97]]},
  {"pattern": "(a?)*", "subject": "", "status": 0, "values": [[], []]},
  {"pattern": "(a*)*", "subject": "aa", "status": 0, "values": [[97, 97], [97, 97]]},
  {"pattern": "(a*)+", "subject": "aa", "status": 0, "values": [[97, 97], [97, 97]]},
  {"pattern": "((a)?)*", "subject": "a", "status": 0, "values": [[97], [97], [97]]},
  {"pattern": "((a*)*)", "subject": "aa", "status": 0, "values": [[97, 97], [97, 97], [97, 97]]},
  {"pattern": "(a{0})*", "subject": "", "status": 0, "values": [[], []]},
  {"pattern": "(a{0}){2}", "subject": "", "status": 0, "values": [[], []]},
  {"pattern": "(a?){2}", "subject": "a", "status": 0, "values": [[97], []]},
  {"pattern": "^*a", "subject": "a", "status": 2, "values": []},
  {"pattern": "$)+", "subject": "a", "status": 1, "values": []},
  {"pattern": "a**", "subject": "aaa", "status": 0, "values": [[97, 97, 97]]},
  {"pattern": "a+?", "subject": "aaa", "status": 0, "values": [[97, 97, 97]]},
  {"pattern": "a{2}*", "subject": "aaa", "status": 0, "values": [[97, 97]]},
  {"pattern": "a{,2}", "subject": "aaa", "status": 0, "values": [[97, 97]]},
  {"pattern": "a{foo}", "subject": "a{foo}", "status": 2, "values": []},
  {"pattern": "{", "subject": "{", "status": 2, "values": []},
  {"pattern": "a{", "subject": "a{", "status": 2, "values": []},
  {"pattern": "a{2", "subject": "a{2", "status": 2, "values": []},
  {"pattern": "a{2,1}", "subject": "aa", "status": 2, "values": []},
  {"pattern": "a{32768}", "subject": "a", "status": 2, "values": []},
  {"pattern": "a)", "subject": "a)", "status": 0, "values": [[97, 41]]},
  {"pattern": "a\\`", "subject": "a`", "status": 1, "values": []},
  {"pattern": "\\`a", "subject": "ab", "status": 0, "values": [[97]]},
  {"pattern": "a\\'", "subject": "ba", "status": 0, "values": [[97]]},
  {"pattern": "[é-ê]+", "subject": "éê", "status": 2, "values": []},
  {"pattern": "[[=é=]]", "subject": "é", "status": 2, "values": []},
  {"pattern": "[[:alpha:]]", "subject": "é", "status": 0, "values": [[195, 169]]},
  {"pattern": "\\w", "subject": "é", "status": 0, "values": [[195, 169]]},
  {"pattern": "\\s", "subject": " ", "status": 0, "values": [[226, 128, 131]]},
  {"pattern": "[^a]", "subject": "\n", "status": 0, "values": [[10]]},
  {"pattern": "^a.b$", "subject": "a\nb", "status": 0, "values": [[97, 10, 98]]},
  {"pattern": "a$", "subject": "a\n", "status": 1, "values": []},
  {"pattern": "(ab|a)(b*)", "subject": "ab", "status": 0, "values": [[97, 98], [97, 98], []]},
  {"pattern": "((a)|(ab))*", "subject": "ab", "status": 0, "values": [[97, 98], [97, 98], [], [97, 98]]},
  {"pattern": "((a)?b)+", "subject": "abb", "status": 0, "values": [[97, 98, 98], [98], [97]]},
  {"pattern": "(a|aa)+\\1", "subject": "aaa", "status": 0, "values": [[97, 97], [97]]},
  {"pattern": "(a?)+\\1", "subject": "a", "status": 0, "values": [[], []]},
  {"pattern": "(a?){0,2}\\1", "subject": "aa", "status": 1, "values": []},
  {"pattern": "(a?){2,3}\\1", "subject": "aaa", "status": 0, "values": [[97, 97, 97], [97]]},
  {"pattern": "((a*)*){2}", "subject": "aa", "status": 0, "values": [[97, 97], [], []]},
  {"pattern": "(a?){2,3}", "subject": "a", "status": 0, "values": [[97], [97]]},
  {"pattern": "((a?)b?)*\\1", "subject": "a", "status": 0, "values": [[97], [], []]},
  {"pattern": "((a?)b?)*\\1", "subject": "aba", "status": 0, "values": [[97, 98, 97], [97, 98], [97]]},
  {"pattern": "((a?)b?)*\\1", "subject": "ababa", "status": 0, "values": [[97, 98, 97, 98, 97], [97, 98], [97]]},
  {"pattern": "((a?)b?)+\\1", "subject": "aba", "status": 0, "values": [[97, 98, 97], [97, 98], [97]]},
  {"pattern": "((a?)b?)+\\1", "subject": "ababa", "status": 0, "values": [[97, 98, 97, 98, 97], [97, 98], [97]]},
  {"pattern": "((a?)b?){2,}\\1", "subject": "ababa", "status": 0, "values": [[97, 98, 97, 98, 97], [97, 98], [97]]},
  {"pattern": "((a*)*)*\\1", "subject": "", "status": 1, "values": []},
  {"pattern": "((a*)*)+\\1", "subject": "", "status": 1, "values": []},
  {"pattern": "((a*)*)+\\1", "subject": "a", "status": 1, "values": []},
  {"pattern": "((a*)*)+\\1", "subject": "aba", "status": 1, "values": []},
  {"pattern": "((a*)*)+\\1", "subject": "abb", "status": 1, "values": []},
  {"pattern": "((a*)*)+\\1", "subject": "ababa", "status": 1, "values": []},
  {"pattern": "((a*)*){1,3}\\1", "subject": "", "status": 1, "values": []},
  {"pattern": "((a*)*){1,3}\\1", "subject": "a", "status": 1, "values": []},
  {"pattern": "((a*)*){1,3}\\1", "subject": "aba", "status": 1, "values": []},
  {"pattern": "((a*)*){1,3}\\1", "subject": "abb", "status": 1, "values": []},
  {"pattern": "((a*)*){1,3}\\1", "subject": "ababa", "status": 1, "values": []},
];
for (const fixture of fixtures) test(`GNU byte ERE: ${fixture.pattern} on ${JSON.stringify(fixture.subject)}`, async () => {
  const ledger = new EreLedger({ maxExpansionBytes: 10000, maxExpansionFields: 100 }, { work: 1000000, states: 100000 });
  const compile = () => compileEreBytes(new TextEncoder().encode(fixture.pattern), ledger, undefined, false, { ranges: true, classes: true, unicode: true });
  if (fixture.status === 2) { await assert.rejects(compile(), EreSyntaxError); return; }
  const result = await matchEreBytes(await compile(), new TextEncoder().encode(fixture.subject), ledger);
  assert.equal(result.matched, fixture.status === 0);
  assert.deepEqual(result.values.map(value => [...value]), fixture.values);
});
