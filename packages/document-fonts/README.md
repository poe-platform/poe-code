# Document fonts

Exact CJK font bytes and independently compressed glyph blocks shared by document conversion and rendering packages. The portable decoder works in Node, Bun, browsers, and Workers without fetching fonts.

```js
import { decodeCjkFont, cjkFontLength } from '@poe-platform/document-fonts';

const bytes = decodeCjkFont(); // A fresh Uint8Array; safe for the caller to own.
console.log(bytes.length === cjkFontLength);
```

For bounded glyph loading, `@poe-platform/document-fonts/cjk-blocks` exports `CJK_FONT_BLOCKS`, indexed by Unicode code point divided by 256. Each entry holds its decoded byte length, zlib-compressed base64 font bytes, and vertical glyph substitutions.

The bundled Document CJK Fallback font and glyph blocks derive from Noto Sans SC and Noto Sans KR and are distributed under the SIL Open Font License. See `LICENSE.Noto`.
