import assert from 'node:assert/strict';
import test from 'node:test';
import { Budget, UnrtfError } from './contracts.js';
import { renderRtf, renderRtfSync, type UnrtfRenderOptions } from './render.js';

const options:UnrtfRenderOptions = {format:'rtf',profile:'gnu-0.21.10',quiet:true,signal:new AbortController().signal};
const encode = (text:string) => new TextEncoder().encode(text);
async function render(input:string, settings = options, chunkSize = 1, budget = new Budget(settings)) {
  async function* source() {
    const bytes = encode(input);
    for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.subarray(i,i + chunkSize);
  }
  let output = '';
  for await (const bytes of renderRtf(source(),settings,budget)) output += new TextDecoder().decode(bytes);
  return output;
}

// Recorded GNU UnRTF 0.21.10 --rtf --quiet output, archive SHA256
// b49f20211fa69fff97d42d6e782a62d7e2da670b064951f14bbff968c93734ae.
// Delimit numeric selectors (GNU's "\\f7123" swallows leading digits), retain
// strict default/scoped font semantics, and escape names instead of losing them.
const cases = [
  ['explicit font', String.raw`{\rtf1{\fonttbl{\f0 Arial;}}\f0 Text}`,
    '{\\rtf\\ansi\n{\\fonttbl \\f0\\froman Arial;}\n{{\\f0 Text}}\n}', '<font face="Arial">Text</font>'],
  ['numeric text', String.raw`{\rtf1{\fonttbl{\f7 Arial;}}\f7 123}`,
    '{\\rtf\\ansi\n{\\fonttbl \\f7\\froman Arial;}\n{{\\f7 123}}\n}', '<font face="Arial">123</font>'],
  ['default, scoped switching and plain reset', String.raw`{\rtf1\deff7{\fonttbl{\f7 Arial;}{\f42 Courier;}}A{\f42 B\plain C}D}`,
    '{\\rtf\\ansi\n{\\fonttbl \\f7\\froman Arial;\\f42\\froman Courier;}\n{{\\f7 A}{\\f42 B}{\\f7 C}{\\f7 D}}\n}',
    '<font face="Arial">A</font><font face="Courier">B</font><font face="Arial">C</font><font face="Arial">D</font>'],
  ['empty table', String.raw`{\rtf1{\fonttbl}Hello}`, '{\\rtf\\ansi\n{Hello}\n}', 'Hello'],
  ['plain text control', String.raw`{\rtf1 Hello}`, '{\\rtf\\ansi\n{Hello}\n}', 'Hello'],
  ['escaped font name', String.raw`{\rtf1{\fonttbl{\f0 A\{B\}\\C\u59?\u233?\u-10179?\u-8704?;}}\f0 Text}`,
    "{\\rtf\\ansi\n{\\fonttbl \\f0\\froman A\\{B\\}\\\\C\\u59\\'3f\\u233\\'3f\\u-10179\\'3f\\u-8704\\'3f;}\n{{\\f0 Text}}\n}",
    '<font face="A{B}\\C;&eacute;😀">Text</font>'],
] as const;

for (const [name,input,expected,html] of cases) test('RTF preserves '+name+' across streaming and synchronous rendering', async () => {
  for (const size of [1,1024]) assert.equal(await render(input,options,size),expected);
  assert.equal(renderRtfSync(encode(input),options),expected);
  // The GNU template intentionally omits the version; strict extraction requires it.
  const versioned = expected.replace('{\\rtf\\ansi','{\\rtf1\\ansi');
  assert.equal(renderRtfSync(encode(versioned),{...options,format:'html',inline:true}),html);
});

test('RTF font names stay escaped with noremap and inline output', async () => {
  const [,input,expected] = cases[5];
  assert.equal(await render(input,{...options,noremap:true}),expected);
  assert.equal(await render(input,{...options,inline:true}),
    "{\\fonttbl \\f0\\froman A\\{B\\}\\\\C\\u59\\'3f\\u233\\'3f\\u-10179\\'3f\\u-8704\\'3f;}\n{\\f0 Text}");
});

test('RTF font table rendering releases reservations on early return and cancellation', async () => {
  for (const cancel of [false,true]) {
    const controller = new AbortController();
    const settings = {...options,signal:controller.signal,limits:{retainedBytes:100000}};
    const budget = new Budget(settings);
    let closed = false;
    async function* source() {
      try { yield encode(cases[0][1]); }
      finally { closed = true; }
    }
    const iterator = renderRtf(source(),settings,budget);
    for (;;) {
      const next = await iterator.next();
      assert.equal(next.done,false);
      if (new TextDecoder().decode(next.value).includes('\\fonttbl')) break;
    }
    if (cancel) {
      controller.abort();
      await assert.rejects(iterator.next(),(error:unknown) => error instanceof UnrtfError && error.code === 'E_CANCELLED');
    } else await iterator.return(undefined);
    assert.equal(closed,true);
    budget.options.signal = new AbortController().signal;
    budget.charge('retainedBytes',100000,0);
  }
});

test('RTF font tables count toward budgets and release ownership on failure', async () => {
  const [,input,expected] = cases[5];
  for (const sync of [false,true]) {
    for (const outputBytes of [15,expected.length - 1,expected.length]) {
      const settings = {...options,limits:{outputBytes,retainedBytes:100000}};
      const budget = new Budget(settings);
      const run = async () => sync ? renderRtfSync(encode(input),settings,budget) : render(input,settings,1,budget);
      if (outputBytes === expected.length) assert.equal(await run(),expected);
      else await assert.rejects(run,(error:unknown) => error instanceof UnrtfError && error.resource === 'outputBytes');
      budget.charge('retainedBytes',100000,0);
    }
  }
});

test('RTF output preserves strict rejection of undeclared fonts and malformed input', async () => {
  for (const input of [String.raw`{\rtf1{\fonttbl}\f0 Text}`, String.raw`{\rtf1{\fonttbl{\f0 Arial;}}\f0 Text`]) {
    const failure = (error:unknown) => error instanceof UnrtfError && error.code === 'E_PARSE';
    await assert.rejects(render(input),failure);
    assert.throws(() => renderRtfSync(encode(input),options),failure);
  }
});
