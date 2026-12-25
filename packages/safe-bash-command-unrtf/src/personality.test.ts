import assert from 'node:assert/strict';
import test from 'node:test';
import { Budget, UnrtfError } from './contracts.js';
import { renderRtf, renderRtfSync, type UnrtfRenderOptions } from './render.js';

const options: UnrtfRenderOptions = {format:'html',profile:'gnu-0.21.10',quiet:true,signal:new AbortController().signal};
const header = '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">\n<html>\n<head>\n<meta http-equiv="content-type" content="text/html; charset=utf-8">\n</head>\n<body>';
const footer = '</body>\n</html>\n';
async function render(input:string, settings = options, chunkSize = 1, budget = new Budget(settings)) {
  async function* source() {
    const bytes = new TextEncoder().encode(input);
    for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.subarray(i,i + chunkSize);
  }
  let output = '';
  for await (const bytes of renderRtf(source(),settings,budget)) output += new TextDecoder().decode(bytes);
  return output;
}

// GNU 0.21.10 output templates, with the package's strict extraction contract.
const cases = [
  ['two cells', '{\\rtf1\\trowd\\intbl A\\cell B\\cell\\row}', '<table border="2">\n<tr><td>A</td>\n<td>B</td>\n</tr>\n</table>\n'],
  ['empty cell and consecutive rows', '{\\rtf1\\trowd\\cell A\\cell\\row{\\trowd B\\cell\\row}Z}', '<table border="2">\n<tr><td></td>\n<td>A</td>\n</tr>\n<tr><td>B</td>\n</tr>\n</table>\nZ'],
  ['font, size and color', '{\\rtf1{\\fonttbl{\\f0 Arial;}}{\\colortbl;\\red255\\green0\\blue16;}\\f0\\fs24\\cf1 A}', '<font face="Arial"><font size="3"><font color="#ff0010">A</font></font></font>'],
  ['nonstandard point size', '{\\rtf1\\fs27 A}', '<span style="font-size:13.5pt">A</span>'],
  ['scoped size and plain', '{\\rtf1\\fs24 A{\\fs20 B\\plain C}D}', '<font size="3">A</font><font size="2">B</font>C<font size="3">D</font>'],
  ['styles stay inside cells', '{\\rtf1\\b\\trowd A\\cell B\\cell\\row Z}', '<b></b><table border="2">\n<tr><td><b>A</b></td>\n<td><b>B</b></td>\n</tr>\n</table>\n<b>Z</b>'],
  ['neighboring emphasis', '{\\rtf1 A{\\b B{\\i C}D}E}', 'A<b>B<i>C</i></b><b>D</b>E'],
] as const;
for (const [name,input,body] of cases) test('GNU HTML preserves '+name+' in streaming and synchronous rendering', async () => {
  const expected = header + body + footer;
  assert.equal(await render(input),expected);
  assert.equal(await render(input,options,1024),expected);
  assert.equal(renderRtfSync(new TextEncoder().encode(input),options),expected);
});

test('GNU text and LaTeX retain flat table boundaries', async () => {
  const input = '{\\rtf1\\trowd A\\cell B\\cell\\row}';
  for (const [format,expected] of [
    ['text','\n-----------------\n\n\tA\tB\n\n'],
    ['latex','\\documentclass[11pt]{article}\n\\title{}\n\n\n\\begin{document}\n\\maketitle\n\n\\begin{tabular}{|lllll}\nA & B & \\hline \\\n\n\\end{tabular}\n\\end{document}\n'],
  ] as const) {
    const settings = {...options,format};
    assert.equal(await render(input,settings),expected);
    assert.equal(renderRtfSync(new TextEncoder().encode(input),settings),expected);
  }
});

test('GNU metadata escapes font attributes even with noremap', async () => {
  const input = '{\\rtf1{\\fonttbl{\\f0 A"<>&;}}\\f0 X}';
  assert.equal(await render(input,{...options,noremap:true}),header+'<font face="A&quot;&lt;&gt;&amp;">X</font>'+footer);
});

test('GNU strict table and style failures preserve limits and release ownership', async () => {
  for (const input of ['{\\rtf1\\trowd X}', '{\\rtf1\\cell}', '{\\rtf1\\row}', '{\\rtf1\\trowd\\trowd}', '{\\rtf1\\fs0 X}', '{\\rtf1\\cf9 X}']) {
    const settings = {...options,limits:{retainedBytes:100000}};
    const budget = new Budget(settings);
    await assert.rejects(render(input,settings,1,budget), (error:unknown) => error instanceof UnrtfError && error.code === 'E_PARSE');
    budget.charge('retainedBytes',100000,0);
    assert.throws(() => renderRtfSync(new TextEncoder().encode(input),settings), (error:unknown) => error instanceof UnrtfError && error.code === 'E_PARSE');
  }
  for (const sync of [false,true]) {
    const input = '{\\rtf1\\trowd A\\cell B\\cell\\row}';
    const settings = {...options,limits:{outputBytes:header.length+10,retainedBytes:100000}};
    const budget = new Budget(settings);
    await assert.rejects(async () => sync ? renderRtfSync(new TextEncoder().encode(input),settings,budget) : render(input,settings,1,budget),
      (error:unknown) => error instanceof UnrtfError && error.resource === 'outputBytes');
    budget.charge('retainedBytes',100000,0);
  }
});

test('GNU default fonts, automatic color and plain restore scoped presentation', async () => {
  const input = '{\\rtf1\\deff0{\\fonttbl{\\f0 Arial;}{\\f1 Courier;}}{\\colortbl;\\red255;}A{\\f1\\cf1 B\\cf0 C\\plain D}E}';
  const expected = header+'<font face="Arial">A</font><font face="Courier"><font color="#ff0000">B</font></font><font face="Courier">C</font><font face="Arial">D</font><font face="Arial">E</font>'+footer;
  assert.equal(await render(input),expected);
  assert.equal(renderRtfSync(new TextEncoder().encode(input),options),expected);
  const latex = {...options,format:'latex' as const};
  assert.ok((await render('{\\rtf1\\fs24 A{\\fs28 B}C}',latex)).includes('\\normalsize{A}{\\large B}\\normalsize{C}'));
});

test('GNU rendering closes its source and releases reservations on early return and cancellation', async () => {
  for (const cancel of [false,true]) {
    const controller = new AbortController();
    const settings = {...options,signal:controller.signal,limits:{retainedBytes:100000}};
    const budget = new Budget(settings);
    let closed = false;
    async function* source() {
      try { yield new TextEncoder().encode('{\\rtf1{\\fonttbl{\\f0 Arial;}}\\f0\\trowd A\\cell B\\cell\\row}'); }
      finally { closed = true; }
    }
    const iterator = renderRtf(source(),settings,budget);
    for (;;) {
      const next = await iterator.next();
      assert.equal(next.done,false);
      if (new TextDecoder().decode(next.value).includes('face=')) break;
    }
    if (cancel) {
      controller.abort();
      await assert.rejects(iterator.next(), (error:unknown) => error instanceof UnrtfError && error.code === 'E_CANCELLED');
    } else await iterator.return(undefined);
    assert.equal(closed,true);
    // Cancellation affects the original signal, so inspect ownership with a live budget signal.
    budget.options.signal = new AbortController().signal;
    budget.charge('retainedBytes',100000,0);
  }
});


test('additional GNU personalities and controls share streaming and synchronous rendering', async () => {
  const input = String.raw`{\rtf1 A{\b B}\par C}`;
  for (const [format,inline,simple,expected] of [
    ['rtf',false,false,'{\\rtf\\ansi\n{A{\\b B}\\par C}\n}'],
    ['vt',false,false,'\n-----------------\nA033[7mB033[m\nC'],
    ['html',true,true,'A<b>B</b><br>\nC'],
  ] as const) {
    const settings = {...options,format,inline,simple};
    assert.equal(await render(input,settings),expected);
    assert.equal(renderRtfSync(new TextEncoder().encode(input),settings),expected);
  }
});

// Recorded with GNU UnRTF 0.21.10 --rtf --quiet and its official rtf.conf.
// BMP and CP1252 outputs match GNU. Its signed/supplementary outputs use unsigned
// units and lose Z: A\u65535\'3f and A\u55357\'3f\u56832\'3f. Keep signed
// UTF-16 and the neighboring text instead. GNU also leaves literal RTF syntax
// unescaped and drops B/C in the scoped-fallback case; neither loss is intended.
for (const [name,input,body,text] of [
  ['BMP',String.raw`{\rtf1\ansi\uc1 caf\u233? \u945?}`,String.raw`caf\u233\'3f \u945\'3f`,'café α'],
  ['CP1252',String.raw`{\rtf1\ansi\ansicpg1252 A\'80\'e9Z}`,String.raw`A\u8364\'3f\u233\'3fZ`,'A€éZ'],
  ['signed unit',String.raw`{\rtf1\ansi A\u-1?Z}`,String.raw`A\u-1\'3fZ`,'A\uffffZ'],
  ['supplementary',String.raw`{\rtf1\ansi A\u-10179?\u-8704?Z}`,String.raw`A\u-10179\'3f\u-8704\'3fZ`,'A😀Z'],
  ['syntax',String.raw`{\rtf1\ansi A\{\u233?\}\\Z}`,String.raw`A\{\u233\'3f\}\\Z`,'A{é}\\Z'],
  ['scoped fallbacks',String.raw`{\rtf1\ansi\uc0 A\u233 B{\uc2\u945??C}D}`,String.raw`A\u233\'3fB\u945\'3fCD`,'AéBαCD'],
] as const) test('RTF Unicode preserves '+name+' through rendering and rereading', async () => {
  const settings = {...options,format:'rtf'};
  const expected = '{\\rtf\\ansi\n{'+body+'}\n}';
  assert.equal(await render(input,settings),expected);
  assert.equal(await render(input,settings,1024),expected);
  assert.equal(renderRtfSync(new TextEncoder().encode(input),settings),expected);
  const strict = {...options,format:'text',profile:'standards-strict' as const};
  // GNU's personality omits the version required by the strict input parser.
  const versioned = expected.replace('{\\rtf\\ansi','{\\rtf1\\ansi');
  assert.equal(await render(versioned,strict),text);
  assert.equal(renderRtfSync(new TextEncoder().encode(versioned),strict),text);
  assert.equal(await render(input,strict),text);
});

test('RTF Unicode escapes metadata and accounts for expanded output bytes', async () => {
  const settings = {...options,format:'rtf'};
  const input = String.raw`{\rtf1{\info{\title \{\u233?\}\\}}\u945?}`;
  const expected = "{\\rtf\\ansi\n{\\info{\\title \\{\\u233\\'3f\\}\\\\}}{\\u945\\'3f}\n}";
  assert.equal(await render(input,settings),expected);
  assert.equal(renderRtfSync(new TextEncoder().encode(input),settings),expected);
  for (const sync of [false,true]) for (const outputBytes of [expected.length-1,expected.length]) {
    const bounded = {...settings,limits:{outputBytes,retainedBytes:100000}};
    const budget = new Budget(bounded);
    const run = () => sync ? renderRtfSync(new TextEncoder().encode(input),bounded,budget) : render(input,bounded,1,budget);
    if (outputBytes === expected.length) assert.equal(await run(),expected);
    else await assert.rejects(async () => run(),(error:unknown) => error instanceof UnrtfError && error.resource === 'outputBytes');
    budget.charge('retainedBytes',100000,0);
  }
});

test('GNU HTML retains Unicode aliases', async () => {
  const input = String.raw`{\rtf1\ansi caf\u233? \u945?}`;
  assert.equal(await render(input,options),header+'caf&eacute; &alpha;'+footer);
  assert.equal(renderRtfSync(new TextEncoder().encode(input),options),header+'caf&eacute; &alpha;'+footer);
});

// Recorded with GNU UnRTF 0.21.10 --html --inline --quiet and official html.conf.
for (const [name,input,body] of [
  ['column 1',String.raw`{\rtf1 A\tab B}`,'A&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nB'],
  ['column 7',String.raw`{\rtf1 ABCDEFG\tab B}`,'ABCDEFG&nbsp;\nB'],
  ['column 8',String.raw`{\rtf1 ABCDEFGH\tab B}`,'ABCDEFGH&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nB'],
  ['repeated tabs',String.raw`{\rtf1 A\tab\tab B}`,'A&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\n&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nB'],
  ['line reset',String.raw`{\rtf1 ABCDEFG\line A\tab B}`,'ABCDEFG<br>\nA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nB'],
  ['paragraph reset',String.raw`{\rtf1 ABCDEFG\par A\tab B}`,'ABCDEFG<br>\nA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nB'],
  ['scoped styles',String.raw`{\rtf1 A{\b B}\tab C}`,'A<b>B</b>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nC'],
  ['escaped characters',String.raw`{\rtf1 <&>\tab B}`,'&lt;&amp;&gt;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nB'],
] as const) test('GNU HTML tab spacing preserves '+name, async () => {
  for (const inline of [false,true]) {
    const settings = {...options,inline};
    const expected = inline ? body : header+body+footer;
    assert.equal(await render(input,settings,1),expected);
    assert.equal(await render(input,settings,1024),expected);
    assert.equal(renderRtfSync(new TextEncoder().encode(input),settings),expected);
  }
});

test('GNU HTML tabs use the selected forced-space template even with noremap', async () => {
  const input = String.raw`{\rtf1 A\tab B}`;
  const settings = {...options,inline:true,noremap:true,personality:{forced_space:'&#160;'}};
  const expected = 'A&#160;&#160;&#160;&#160;&#160;&#160;&#160;\nB';
  assert.equal(await render(input,settings),expected);
  assert.equal(renderRtfSync(new TextEncoder().encode(input),settings),expected);
});

test('HTML tab expansion accounts for output bytes and releases retained memory on failure', async () => {
  const input = String.raw`{\rtf1 A\tab B}`;
  const expected = 'A&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nB';
  for (const sync of [false,true]) for (const outputBytes of [expected.length-1,expected.length]) {
    const settings = {...options,inline:true,limits:{outputBytes,retainedBytes:100000}};
    const budget = new Budget(settings);
    const run = () => sync ? renderRtfSync(new TextEncoder().encode(input),settings,budget) : render(input,settings,1,budget);
    if (outputBytes === expected.length) assert.equal(await run(),expected);
    else await assert.rejects(async () => run(),(error:unknown) => error instanceof UnrtfError && error.resource === 'outputBytes');
    budget.charge('retainedBytes',100000,0);
  }
});

test('strict text keeps literal tabs and paragraph boundaries', async () => {
  const input = String.raw`{\rtf1 A\tab\tab B\par C\tab D}`;
  const settings = {...options,format:'text',profile:'standards-strict' as const};
  const expected = 'A\t\tB\nC\tD';
  assert.equal(await render(input,settings),expected);
  assert.equal(renderRtfSync(new TextEncoder().encode(input),settings),expected);
});
