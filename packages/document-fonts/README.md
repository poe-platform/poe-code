# Document fonts

Exact CJK font bytes shared by document conversion and rendering packages. The portable decoder works in Node, Bun, browsers, and Workers without fetching fonts.

```js
import { decodeCjkFont, cjkFontLength } from '@poe-platform/document-fonts';

const bytes = decodeCjkFont(); // A fresh Uint8Array; safe for the caller to own.
console.log(bytes.length === cjkFontLength);
```

The bundled Document CJK Fallback font is derived from Noto Sans SC and distributed under the SIL Open Font License. See `LICENSE.Noto`.
