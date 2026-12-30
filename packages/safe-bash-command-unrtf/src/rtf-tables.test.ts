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

const table = (second:string, suffix:string) =>
  String.raw`{\rtf1\trowd\cellx1000\cellx2000\intbl A\cell ${second}\cell\row\pard ${suffix}}`;

// Independently scan the emitted ASCII subset: a control word consumes letters,
// an optional signed numeric parameter, and one delimiter space. Escaped syntax
// remains visible; grouping and source newlines do not. No production reader is
// used here (the legacy RTF personality omits table-layout declarations).
function visibleAscii(output:string):string {
  return output.replace(/\\[a-zA-Z]+(?:-?\d+)? ?|\\([\\{}])|[{}\r\n]/g,
    (_token, escaped:string | undefined) => escaped ?? '').replace(/[ \t]/g,'');
}

for (const second of ['B','3B','-3B','!B',' B','']) for (const suffix of ['TAIL','!TAIL','-42TAIL']) {
  test('RTF table controls preserve '+JSON.stringify([second,suffix]), async () => {
    const input = table(second,suffix);
    const expected = '{\\rtf\\ansi\n{A\n\\cell '+second+'\n\\cell \\row '+suffix+'}\n}';
    const payload = ('A'+second+suffix).replaceAll(' ','');
    for (const output of [await render(input),await render(input,options,1024),renderRtfSync(encode(input),options)]) {
      assert.equal(visibleAscii(output),payload);
      assert.equal(output,expected);
    }
  });
}

for (const [input,payload] of [
  [String.raw`{\rtf1 PLAIN}`,'PLAIN'],
  [String.raw`{\rtf1 Alpha3B!TAIL}`,'Alpha3B!TAIL'],
  [String.raw`{\rtf1 A\par B\par TAIL}`,'ABTAIL'],
  [String.raw`{\rtf1 A\{B\}TAIL}`,'A{B}TAIL'],
  [String.raw`{\rtf1\trowd A\cell{\b B}\cell\row\trowd 3C\cell -4D\cell\row\pard{\i TAIL}}`,'AB3C-4DTAIL'],
] as const) test('RTF table neighbors preserve '+payload, async () => {
  const expected = renderRtfSync(encode(input),options);
  assert.equal(visibleAscii(expected),payload);
  for (const size of [1,1024]) assert.equal(await render(input,options,size),expected);
});

test('RTF custom table templates remain literal, including empty boundaries', async () => {
  for (const cellEnd of ['|','']) {
    const settings = {...options,personality:{table_cell_end:cellEnd,table_row_end:';'}};
    const expected = 'A'+cellEnd+'B'+cellEnd+';TAIL';
    assert.equal(await render(table('B','TAIL'),settings),expected);
    assert.equal(renderRtfSync(encode(table('B','TAIL')),settings),expected);
  }
});

test('RTF table delimiters count toward output limits and release reservations', async () => {
  const input = table('3B','TAIL');
  const expected = '{\\rtf\\ansi\n{A\n\\cell 3B\n\\cell \\row TAIL}\n}';
  for (const sync of [false,true]) for (const outputBytes of [expected.length-1,expected.length]) {
    const settings = {...options,limits:{outputBytes,retainedBytes:100000}};
    const budget = new Budget(settings);
    const run = async () => sync ? renderRtfSync(encode(input),settings,budget) : render(input,settings,1,budget);
    if (outputBytes === expected.length) assert.equal(await run(),expected);
    else await assert.rejects(run,(error:unknown) => error instanceof UnrtfError && error.resource === 'outputBytes');
    budget.charge('retainedBytes',100000,0);
  }
});
