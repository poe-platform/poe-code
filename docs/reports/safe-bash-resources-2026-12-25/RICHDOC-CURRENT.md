# Rich Markdown → DOCX: features and resource cost — interim

All four routes preserve the nine structural features in the same 536-byte Markdown fixture and referenced 64×48 PNG: complete Unicode/body text, bold, italic, external link relationship, Word table, list numbering, referenced image pixels, referenced footnote and Office Math. Every output passes these checks after its measured process exits. Nine valid-ZIP/XML feature-loss controls are rejected.

Cells show whole-process peak RSS range / median CPU across ten validated fresh-process trials. Native Rust uses the same frozen source revision as Rust/WASM. The JS and Rust compatibility implementations remain distinct from upstream Pandoc; this fixture does not establish full option or document-format parity.

| Workload | Published JS · Node | Native Rust | Rust/WASM · Node | Upstream Pandoc WASM · Node |
|---|---:|---:|---:|---:|
| Rich Markdown → DOCX | 244.3–254.4 MiB / 0.5438 s | 20.2–21.0 MiB / 0.0038 s | 221.1–245.0 MiB / 0.3641 s | 373.7–377.2 MiB / 1.2002 s |
| DOCX output bytes | 23196 | 23204 | 23204 | 12298–12299 |

The JS/native-Rust/Rust-WASM DOCX files store XML without ZIP compression. Upstream Pandoc uses deflated XML and a different style/template structure. Output size therefore reflects packaging as well as content.

The first fixture used an absolute `/image.png` URI. The published JS converter explicitly rejected it with `E_CAPABILITY: Only relative local image resources are supported`. The costs above use the supported relative `image.png` URI on every route. The original failure and original three successful-route cohorts remain preserved; they are not pooled into this table.

## Rendering qualification and font limits

Each retained qualification DOCX was subsequently rendered using the same frozen LibreOffice WASM and its default font environment, then rasterized by native MuPDF. These supplemental conversion costs are excluded from the DOCX table. All four PDFs fit one Letter page; every extracted character remains within page bounds. Heading, emphasis, table, lists, image, footnote and equation were visually checked. The JS/native-Rust/Rust-WASM page rasters are pixel-identical; upstream Pandoc uses different heading, table, caption and inline-code presentation.

**The Chinese phrase `中文` is preserved in all four DOCX files but is visually missing from all four rendered PDFs.** Text extraction returns a wrong repeated character. This establishes a downstream default-font/rendering limitation for this fixture; these PDFs are not qualified as faithful multilingual outputs. A separate payload inspection found that none of the 126 shipped font resources maps these two characters. Adding an external font through the tested directory/configuration routes still failed; the remaining adapter/renderer cause is not isolated. See FONT-RESOURCES-CURRENT.md for the font evidence and the independently qualified Typst font-path profile. Do not use the successful structural DOCX check as evidence that the default office bundle can render arbitrary languages.

The lighter renderer choice must account for supplied fonts and visible content. Latin, Greek and Cyrillic samples remain visible here; this small fixture is not a general script-coverage certification.

Exact fixtures, drivers, binary/source receipts and per-trial keys: richdoc-relative-fixture-receipt.json, richdoc-relative-run-receipt.json and richdoc-relative-summary.json. Rendered samples and per-member ZIP sizes: richdoc-render-qualification.json.

Supporting evidence: [richdoc-relative-fixture-receipt.json](richdoc-relative-fixture-receipt.json) · [richdoc-relative-run-receipt.json](richdoc-relative-run-receipt.json) · [richdoc-render-qualification.json](richdoc-render-qualification.json).
