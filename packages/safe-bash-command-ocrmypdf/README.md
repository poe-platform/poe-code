# Searchable PDFs for Safe Bash

Add searchable text to scanned PDF pages in the virtual filesystem.
Register the plugin from Safe Bash. Its published package includes the native OCR
engine and English model for macOS and glibc Linux on ARM64/x64:

```js
import { ocrmypdfCommands } from '@poe-platform/safe-bash/commands/ocrmypdf';
shell.use(ocrmypdfCommands());
await shell.exec('ocrmypdf scan.pdf searchable.pdf --sidecar text.txt');
```

English is included. Pass `models: { kor: modelBytes }` to use `-l kor`.
`--skip-text` preserves pages that already contain text; `--force-ocr` rasterizes
them and replaces their OCR. Use `--deskew` to straighten scans, `--oversample`
to set minimum OCR resolution, and `--optimize 0` to disable optimization.
Sidecars include page-range markers for skipped pages. `limits` bounds bytes,
pixels, pages and processing time. Node.js only. See the
[OCR package](../tesseract-rust/README.md) for supported options and platforms.
