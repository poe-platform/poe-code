# OCR with identical model bytes — interim

This closes a model difference in the first OCR comparison. The original WASM route used BEST_INT; the native addon embeds tessdata_fast. The selected fast English file is found byte-for-byte inside the frozen native addon at offset 11259528. WASM receives those exact bytes. Original model-unmatched results remain in OCR-CURRENT.md.

Cells show process peak RSS min–max MiB / median CPU seconds, plus maximum word error rate and valid count. Counts below ten remain provisional.

| Fixture | Native addon / Node | WASM / Node | Native addon / Bun | WASM / Bun |
|---|---:|---:|---:|---:|
| card | 103.8–104.9 / 0.1749; WER 0.000% (n=10) | 126.0–130.4 / 0.3630; WER 0.000% (n=10) | 73.4–78.8 / 0.1307; WER 0.000% (n=10) | 129.5–142.5 / 0.4845; WER 0.000% (n=10) |
| page | 117.1–118.6 / 0.5569; WER 0.000% (n=10) | 149.9–158.7 / 1.0905; WER 0.000% (n=10) | 86.6–92.3 / 0.5208; WER 0.000% (n=10) | 150.0–159.2 / 1.2415; WER 0.000% (n=10) |
| scan | 116.8–117.8 / 0.5135; WER 0.000% (n=10) | 144.0–154.7 / 1.0455; WER 0.000% (n=10) | 86.7–91.7 / 0.4647; WER 0.000% (n=10) | 138.8–148.3 / 1.1908; WER 0.000% (n=10) |

All routes use PSM6 and identical rendered card/page/scan images. Recognized words are compared independently with the rendering source, preserving case and punctuation. Engine builds and wrappers still differ; this is not a test of execution format alone. Repeated runs establish resource variation, not broader language/image accuracy.

Model SHA256: 7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2. Source revision and binary/model receipts are in ocr-matched-model-receipt.json. Resource/quality records remain in ocr-matched-summary.json and runs/ocr-matched-cold-*/.

Supporting evidence: [ocr-matched-model-receipt.json](ocr-matched-model-receipt.json).
