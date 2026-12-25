# ImageMagick memory configuration and precision — interim

The existing Q16 HDRI build resized the same 3200 × 2400 PPM to a 1600 × 1200 PNG in every run. Only the factory memory option changed. Each output has the expected dimensions and its decoded pixels differ from the native Pillow Lanczos reference by less than 3 per channel on the 0–255 scale. Ten fresh processes per cell; startup and output capture are included.

| Runtime | WASM memory option | Peak logical reservation MiB | Measured peak RSS min–max MiB | Median CPU seconds | Valid trials |
|---|---:|---:|---:|---:|---:|
| bun | 512 | 1024.19 | 522.4–596.5 | 1.2927 | 10 |
| bun | 256 (default) | 512.19 | 517.8–578.7 | 1.2902 | 10 |
| node | 512 | 1024.19 | 468.3–479.1 | 1.1997 | 10 |
| node | 256 (default) | 512.19 | 470.6–477.8 | 1.1969 | 10 |

The logical reservation doubles with this option; physical peak RSS does not. On this input the measurements do not justify a blanket increase to 512 MiB as a memory optimization. They also do not establish that 256 MiB is sufficient for every image: dimensions, precision and operation determine pixel-cache requirements. Keep admission limits separate from physical process memory.

The lower-cost standalone Q8 candidate has a measurable precision tradeoff. A separate fidelity check fed both implementations an image containing every 16-bit grayscale value and requested 16-bit PNG output:

| Implementation | Output depth | Distinct grayscale values | Exact preservation |
|---|---:|---:|---|
| Standalone Q8 candidate | 8 bits | 256 | No |
| Existing Q16 HDRI worker | 16 bits | 65,536 | Yes |

On a common 16-bit scale, the Q8 maximum absolute error is 128 and mean absolute error is 64.248; both preserve black and white endpoints. The Q16 output has zero error. These are fidelity measurements, not performance trials. Q8 remains a candidate for explicitly 8-bit workflows, but this test rules out treating it as an equivalent replacement for high-precision work. The original unnormalized error calculation remains preserved as excluded diagnostic evidence.

The direct candidate and the existing worker also differ in filesystem, resource limits and cancellation contracts. The timing gap does not isolate the cost of precision or sandboxing. See [candidate measurements](IMAGEPDF-CURRENT.md).

Evidence: magick-memory-receipt.json, magick-memory-summary.json, image-precision-v2.json and the named per-run qualifications. All exact input/output hashes are retained.

Supporting evidence: [image-precision-v2.json](image-precision-v2.json) · [magick-memory-receipt.json](magick-memory-receipt.json).
