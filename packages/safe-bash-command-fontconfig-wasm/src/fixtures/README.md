Font stream regression fixtures, gzip-compressed to keep the repository small:

- `DejaVuSansMono.ttf.gz`: DejaVu Sans Mono Book, 343,140 bytes uncompressed.
  SHA256: `c805f9436dbc268644c1d9584f01a601a653e028e08fd74b9b949f6cf8304d88`.
- `two-face.ttc.gz`: collection containing DejaVu Sans Book and DejaVu Sans
  Mono Book. Both DejaVu fixtures use [LICENSE.DejaVu](LICENSE.DejaVu).
- `cff.otf.gz`: Nimbus Sans Regular from URW Base35, using
  [LICENSE.URW](LICENSE.URW).

The family/style strings in `stream.test.ts` were recorded with native
Fontconfig 2.15.0. Tests use those strings without invoking native Fontconfig.
