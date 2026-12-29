# Pillow for Pyodide 314.0.6

The retained wheel is Pillow 12.2.0 rebuilt for CPython 3.14 and the
`pyemscripten_2026_0_wasm32` ABI with libtiff 4.4.0's Deflate codec enabled.
It is a package build input; consumers load its bundled bytes offline.

Recipes come from [pyodide-recipes at b7c6155](https://github.com/pyodide/pyodide-recipes/tree/b7c6155fa29d773c53cb0825d28f04d65cf76d32/packages).
The upstream libtiff recipe builds only the JPEG port before configuring and
relies on autodetection for zlib. The upstream wheel consequently reports
`AdobeDeflate compression support is not configured.` Our recipe builds the
zlib port, supplies `-sUSE_ZLIB=1` during compilation and linking, explicitly
requests zlib, and checks `ZIP_SUPPORT` before building. The cross-compilation
host is explicit. Pillow and libwebp retain their upstream feature selection.
The Pillow post-build step includes the linked libraries' notices; wheel
repacking regenerates `RECORD`.

`wheels.json` pins this wheel's actual SHA-256 separately from `pyodideSha256`,
the original Pyodide 314.0.6 wheel hash. The latter guards the runtime base;
the filename, distribution version, ABI, and native dependency closure remain
compatible with the existing Python command's loader. This is a local rebuild
of the same distribution, not a new upstream Pillow version.

## Rebuilding

Use Python 3.14 with `pyodide-build==0.39.4`. Its cross-build environment
314.0.6 selects CPython 3.14.2 and Emscripten 5.0.3, including Pyodide's SDK
patches. Sources and hashes are in the three recipes. From the repository root,
with the build environment activated:

```sh
mkdir -p .cache/pillow-build/tmp
cp -R packages/safe-bash-python-libraries/vendor/recipes .cache/pillow-build/
export PYODIDE_XBUILDENV_PATH="$PWD/.cache/pillow-build/xbuildenv"
export TMPDIR="$PWD/.cache/pillow-build/tmp"
export UV_CACHE_DIR="$PWD/.cache/pillow-build/uv-cache"
export PIP_CACHE_DIR="$PWD/.cache/pillow-build/pip-cache"
export SOURCE_DATE_EPOCH=1767225600
pyodide xbuildenv install 314.0.6
pyodide build-recipes Pillow --recipe-dir .cache/pillow-build/recipes --n-jobs 2
cp .cache/pillow-build/recipes/Pillow/dist/*.whl packages/safe-bash-python-libraries/vendor/
sha256sum packages/safe-bash-python-libraries/vendor/*.whl
```

Update only the Pillow asset hash in `wheels.json` after rebuilding. Run the
owning package's `build`, `lint`, and `test:unit` scripts. The TIFF tests use
native Pillow 12.2.0 fixtures and an independent UTIF reader to check both
Deflate names and raw/PackBits/LZW across L/RGB/RGBA and one/three pages.
They exercise the real wheel selection directly and through the published
Python command with runtime fetches disabled. Remove `.cache/pillow-build`
after qualification.
