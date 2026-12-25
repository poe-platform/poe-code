`shapes.pdf` is a 128 × 128 point page with a white background and solid red and blue rectangles.

Recorded command: `mutool draw -N -q -F png -o rendered.png shapes.pdf`.
MuPDF 1.23.10 native and MuPDF 1.28.6 upstream WASM both produced a 128 × 128 image with decoded RGBA SHA-256
`ac6be32f69543e2ef892aa5579aa9fe204969e18b6b4c35ecbf19dbe59173827`.
ICC was explicitly disabled on both. Tests compare decoded pixels to this recorded hash and never invoke a reference executable.
