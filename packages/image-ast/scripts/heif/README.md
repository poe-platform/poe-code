The portable HEIF codec is built from libheif 1.23.7, libde265 1.0.16, Kvazaar revision `96aa3ed05a9a86b422d307b8618c91d12919bc73` and AOM 3.12.1 with Emscripten 4.0.13. The generated JavaScript runs synchronously in Node, browsers and Workers without dynamic compilation, filesystem capabilities or threads. Each operation owns a separate arena, capped at 256 MiB; libheif retains its parser security limits with a 16,777,216-pixel ceiling.

To rebuild or replace the codec, download these source archives to a directory:

- https://github.com/strukturag/libheif/releases/download/v1.23.7/libheif-1.23.7.tar.gz
- https://github.com/strukturag/libde265/releases/download/v1.0.16/libde265-1.0.16.tar.gz
- https://codeload.github.com/ultravideo/kvazaar/tar.gz/96aa3ed05a9a86b422d307b8618c91d12919bc73 (save as `kvazaar-96aa3ed05a9a86b422d307b8618c91d12919bc73.tar.gz`)
- https://storage.googleapis.com/aom-releases/libaom-3.12.1.tar.gz

Run `node packages/image-ast/scripts/heif/build.mjs <archive-directory> <emsdk>/upstream/emscripten/emcc` from the repository, then rebuild image-ast. The script checks source hashes, applies the included patches to omit unused Embind APIs and expose Kvazaar chroma selection, and emits `src/codecs/heif-runtime/runtime.js` and `LICENSE.heif`. The bridge source, patch, build recipe and original license texts accompany the package. libheif and libde265 use LGPL-3.0-or-later; their terms permit modifying and relinking these components. The generated runtime includes their notices, the Kvazaar BSD license, and AOM's license and patent grant.

The pinned Kvazaar revision supports non-subsampled HEVC color; 2.3.1 only encodes 4:2:0. `kvazaar-chroma.patch` exposes its 420/422/444 selection through libheif’s standard `chroma` encoder parameter. Both portable image-ast and the ImageMagick Wasm build use this patch.
