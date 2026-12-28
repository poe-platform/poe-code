# Document fonts

Exact document font bytes and independently compressed CJK glyph blocks shared by document conversion and rendering packages. The portable decoders work in Node, Bun, browsers, and Workers without fetching fonts.

```js
import { decodeCjkFont, cjkFontLength } from '@poe-platform/document-fonts';

const bytes = decodeCjkFont(); // A fresh Uint8Array; safe for the caller to own.
console.log(bytes.length === cjkFontLength);
```

For bounded glyph loading, `@poe-platform/document-fonts/cjk-blocks` exports `CJK_FONT_BLOCKS`, indexed by Unicode code point divided by 256. Each entry holds its decoded byte length, zlib-compressed base64 font bytes, and vertical glyph substitutions.

Latin fonts load separately, so importing one face does not load the others:

```js
import font from '@poe-platform/document-fonts/latin/DejaVuSans';
import { decodeFont } from '@poe-platform/document-fonts/decode';

console.log(font.size); // Decoded byte length, available before allocation.
const bytes = decodeFont(font); // A fresh Uint8Array.
```

Available faces are `LiberationSans-Regular`, `DejaVuSans` (2.37), `DejaVuSans-2.35`, `DejaVuSans-Bold`, `DejaVuSansMono-Bold`, `DejaVuSansMono-Oblique`, and `DejaVuSansMono-BoldOblique`. Each module exposes the decoded `size` and base64 ZIP `zip` containing `font.ttf`.

The bundled Document CJK Fallback font and glyph blocks derive from Noto Sans SC and Noto Sans KR and are distributed under the SIL Open Font License. See `LICENSE.Noto`.
Liberation Sans uses the SIL Open Font License (`LICENSE.Liberation`). DejaVu uses the Bitstream Vera license with public domain changes (`LICENSE.DejaVu`).
