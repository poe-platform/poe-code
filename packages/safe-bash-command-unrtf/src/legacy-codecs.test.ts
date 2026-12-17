import assert from 'node:assert/strict';
import test from 'node:test';
import { extractRtf, renderRtfSync, UnrtfError, type UnrtfOptions } from './index.js';

async function text(input: string, options: UnrtfOptions = {signal: new AbortController().signal}) {
  async function* source() {
    for (const byte of new TextEncoder().encode(input)) yield Uint8Array.of(byte);
  }
  let output = '';
  for await (const event of extractRtf(source(), options)) if (event.kind === 'text') output += event.text;
  return output;
}

// Recorded byte mappings from Microsoft codepages (SheetJS codepage 1.15.0)
// and Unicode's Adobe Symbol table. Extraction follows the strict package contract.
for (const [charset, page, hex, expected] of [
  [2,42,'4142616222a5','ΑΒαβ∀∞'], [254,437,'82e0','éα'],
  [78,10001,'82a0','あ'], [81,10002,'a4a4','中'], [79,10003,'b0a1','가'],
  [80,10008,'d6d0','中'], [83,10005,'e0','א'], [84,10004,'c1','ء'],
  [85,10006,'b0','Α'], [86,10081,'da','Ğ'], [87,10021,'a1','ก'],
  [88,10029,'81','Ā'], [89,10007,'80','А'], [130,1361,'8861','가'],
  [0,1252,'80','€'],
] as const) test(`legacy charset ${charset} / codepage ${page} decodes fragmented bytes`, async () => {
  let escaped = '';
  for (let i = 0; i < hex.length; i += 2) escaped += "\\'" + hex.slice(i, i + 2);
  const input = `{\\rtf1{\\fonttbl{\\f0\\fcharset${charset} Font;}}\\f0 ${escaped}}`;
  assert.equal(await text(input), expected);
});

test('Symbol names, ASCII glyphs, escapes and default-font restoration share the decoder', async () => {
  const input = "{\\rtf1\\deff0{\\fonttbl{\\f0 Symbol;}{\\f1\\cpg1252 Arial;}}AB{\\f1\\'80\\plain ab}\\'22\\'a5}";
  assert.equal(await text(input), 'ΑΒ€αβ∀∞');
  assert.equal(renderRtfSync(new TextEncoder().encode(input), {
    format: 'text', signal: new AbortController().signal,
  }), 'ΑΒ€αβ∀∞');
  assert.equal(await text('{\\rtf1\\ansicpg42 A\\{B\\}\\\\}'), 'Α{Β}∴');
});

test('DOS document encodings and legacy font names decode without ambient codecs', async () => {
  assert.equal(await text("{\\rtf1\\pc\\'82\\'e0}"), 'éα');
  assert.equal(await text("{\\rtf1\\pca\\'82\\'d0}"), 'éð');
  const names = [];
  async function* source() { yield new TextEncoder().encode("{\\rtf1{\\fonttbl{\\f0\\cpg1361\\'88\\'61;}{\\f1\\fcharset254 Caf\\'82;}}}"); }
  for await (const event of extractRtf(source(), {signal:new AbortController().signal})) {
    if (event.kind === 'font') names.push(event.font.name);
    assert.notEqual(event.kind, 'text');
  }
  assert.deepEqual(names, ['가', 'Café']);
});

test('legacy multibyte state survives formatting but fails at encoding boundaries', async () => {
  assert.equal(await text("{\\rtf1\\ansicpg1361\\'88\\b\\'61}"), '가');
  for (const suffix of ['}', '{X}}', '\\ansicpg1252 X}', '\\u65 ?}', "\\'00}"]) {
    await assert.rejects(() => text("{\\rtf1\\ansicpg1361 A\\'88" + suffix),
      (error: unknown) => error instanceof UnrtfError && error.code === 'E_ENCODING');
  }
  for (const bytes of ["\\'ff", "\\'00A"]) {
    await assert.rejects(() => text('{\\rtf1\\ansicpg42 ' + bytes + '}'), {code:'E_ENCODING'});
  }
  await assert.rejects(() => text('{\\rtf1\\ansicpg99999 X}'), {code:'E_CODEC'});
});

test('legacy Unicode output retains byte budgets and source cleanup', async () => {
  let closed = false, prefix = '';
  async function* source() {
    try { yield new TextEncoder().encode('{\\rtf1\\ansicpg42 AB}'); }
    finally { closed = true; }
  }
  await assert.rejects(async () => {
    for await (const event of extractRtf(source(), {signal:new AbortController().signal, limits:{outputBytes:2}})) {
      if (event.kind === 'text') prefix += event.text;
    }
  }, (error: unknown) => error instanceof UnrtfError && error.code === 'E_LIMIT' && error.resource === 'outputBytes');
  assert.equal(prefix, 'Α');
  assert.equal(closed, true);
});
