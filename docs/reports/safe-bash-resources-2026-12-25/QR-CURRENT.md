# QR decoding: JavaScript versus ZXing WASM

The same predecoded RGBA image and dimensions are supplied to jsQR 1.4.0 (TypeScript compiled to JavaScript) and ZXing WASM 3.1.9 (C++/WASM reader). Every output must equal the original QR payload byte for byte, checked after process exit. No PNG parsing, camera access or QR generation is measured. Original 205×205, 345×345 and 685×685 fixtures are frozen; larger images also contain longer payloads. These profiles do not isolate pixel area alone.

Cold cells show **whole-process kernel peak RSS range in MiB / median user-plus-system CPU seconds (qualified/attempted)**. Both hosts use the same driver, inputs and package artifacts, with shuffled engine/size order and adjacent randomized host pairs. These are direct APIs, without a SafeFS command, disposable worker or resource-budget contract.

| Original QR image | jsQR · Node | jsQR · Bun | ZXing WASM · Node | ZXing WASM · Bun |
|---|---:|---:|---:|---:|
| 205×205 | 73.3–75.4 / 0.0694 (10/10) | 50.3–52.6 / 0.0529 (10/10) | 64.7–69.2 / 0.0486 (10/10) | 56.4–59.6 / 0.0548 (10/10) |
| 345×345 | 75.1–77.4 / 0.0835 (10/10) | 58.1–61.4 / 0.0846 (10/10) | 69.4–70.3 / 0.0550 (10/10) | 58.5–61.9 / 0.0602 (10/10) |
| 685×685 | 80.3–82.2 / 0.1392 (10/10) | 64.1–67.5 / 0.1520 (10/10) | 80.6–83.5 / 0.0912 (10/10) | 70.7–73.6 / 0.0951 (10/10) |

## Initialization and first decode

Initialization CPU covers module import and engine setup after the RGBA input is ready. First-decode CPU covers the first API call. These are process CPU intervals and may include concurrent engine activity. Initialized RSS is a point sample; observed WASM capacity is the largest sum of main-thread memory buffers seen at phase boundaries. Neither is a process peak or a memory limit. A zero observed WASM capacity means this observer recorded no such buffer.

| Engine / host / size | Valid cold processes | Median initialization CPU · s | Median first-decode CPU · s | Initialized RSS range · MiB | Observed WASM capacity range · MiB |
|---|---:|---:|---:|---:|---:|
| jsqr / node / small | 10 | 0.01008 | 0.03034 | 59.2–60.6 | 0.00–0.00 |
| jsqr / node / medium | 10 | 0.01024 | 0.04431 | 59.7–60.8 | 0.00–0.00 |
| jsqr / node / large | 10 | 0.01032 | 0.09163 | 61.4–62.5 | 0.00–0.00 |
| jsqr / bun / small | 10 | 0.00551 | 0.02613 | 32.5–33.2 | 0.00–0.00 |
| jsqr / bun / medium | 10 | 0.00544 | 0.05266 | 33.0–33.4 | 0.00–0.00 |
| jsqr / bun / large | 10 | 0.00534 | 0.12548 | 34.1–34.7 | 0.00–0.00 |
| zxing / node / small | 10 | 0.01130 | 0.00964 | 59.9–60.7 | 21.25–21.25 |
| zxing / node / medium | 10 | 0.01191 | 0.01497 | 60.5–61.1 | 21.25–21.25 |
| zxing / node / large | 10 | 0.01157 | 0.04470 | 61.7–62.4 | 21.25–21.25 |
| zxing / bun / small | 10 | 0.01901 | 0.00906 | 51.7–54.2 | 21.25–21.25 |
| zxing / bun / medium | 10 | 0.01910 | 0.01378 | 51.8–55.4 | 21.25–21.25 |
| zxing / bun / large | 10 | 0.01994 | 0.03700 | 52.7–55.8 | 21.25–21.25 |

## Twenty decodes in one process

Three fresh repeated-use processes per engine/host/size are planned. Each process decodes the same retained image twenty times and independently validates all outputs after exit. Later-call CPU is computed per process over calls 2–20; calls are not counted as independent process samples. After driver references are dropped, there are two seconds of natural idle without forced GC. Module caches remain loaded.

| Engine / host / size | Successful / attempted processes | Peak RSS range · MiB | Total CPU range · s | Later-call median CPU range · s | Final idle RSS range · MiB |
|---|---:|---:|---:|---:|---:|
| jsqr / node / small | 3/3 | 77.9–78.9 | 0.1701–0.1894 | 0.00225–0.00242 | 77.3–77.9 |
| jsqr / node / medium | 3/3 | 79.6–81.1 | 0.3256–0.3412 | 0.00718–0.00808 | 77.7–79.9 |
| jsqr / node / large | 3/3 | 102.6–106.9 | 0.9297–0.9937 | 0.03158–0.03375 | 94.5–106.9 |
| jsqr / bun / small | 3/3 | 59.7–62.3 | 0.2297–0.2527 | 0.00296–0.00345 | 53.0–54.3 |
| jsqr / bun / medium | 3/3 | 65.5–66.5 | 0.3907–0.4186 | 0.00704–0.00766 | 56.8–60.0 |
| jsqr / bun / large | 3/3 | 81.2–81.8 | 1.0189–1.0775 | 0.03374–0.03648 | 57.4–58.3 |
| zxing / node / small | 3/3 | 80.9–82.4 | 0.1222–0.1259 | 0.00077–0.00083 | 75.2–79.6 |
| zxing / node / medium | 3/3 | 80.1–82.0 | 0.1471–0.1494 | 0.00170–0.00179 | 75.3–77.8 |
| zxing / node / large | 3/3 | 82.1–82.3 | 0.2174–0.2210 | 0.00488–0.00501 | 79.7–80.5 |
| zxing / bun / small | 3/3 | 66.5–68.0 | 0.1304–0.1415 | 0.00098–0.00112 | 61.4–62.8 |
| zxing / bun / medium | 3/3 | 72.0–74.8 | 0.1976–0.2048 | 0.00166–0.00189 | 62.8–68.0 |
| zxing / bun / large | 3/3 | 77.5–78.6 | 0.2872–0.2925 | 0.00528–0.00553 | 67.8–69.2 |

jsQR only decodes QR codes; ZXing supports additional barcode formats, restricted to QR here. Defaults remain unchanged except for that ZXing format selection. This clean synthetic ASCII-text corpus does not qualify arbitrary camera images, multiple symbols, binary payloads, arbitrary-angle rotations, damage or format-wide parity. jsQR 1.4.0 was published in April 2021; that age is a maintenance consideration, not a security or correctness conclusion. Exact license, repository metadata, package integrity and installed-file hashes are retained in the [artifact receipt](qr-install-receipt.json).

Earlier ZXing costs are preserved in the candidate overview. That earlier driver writes full decoder metadata; this common driver writes only the complete decoded text for both engines. Do not pool these cohorts or interpret whole-process differences as allocations caused solely by the WASM format.

[Full measurements and failure keys](qr-summary.json) · [Frozen driver, input and runtime hashes](qr-run-receipt.json).

An initial audit postprocessing error accessed a field absent from the ordinary collector after jsQR had exited successfully. That exploratory record is preserved as a harness failure, not a decoder failure or successful cost. The corrected qualification uses a separate prefix and leaves the measured JavaScript driver unchanged. [Harness correction record](qr-harness-correction.json).

[Original QR payloads and geometry](qr-input-evidence.json) · [Standalone evidence verifier](verify-qr-portable.py). The verifier recomputes costs from the distributed raw evidence; it does not rerun a decoder.

A separate compatibility diagnostic passes 84/84 cases across both engines and hosts: original images, three quarter-turn rotations, RGB inversion, and uniform white/black negatives at all three sizes. Python independently reconstructs each raster and checks every returned payload. These results are excluded from performance cells. [Complete transformation results](qr-transform-qualification.json).
