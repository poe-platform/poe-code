# Portable font rendering

Render image text with a bundled FreeType runtime instead of a system font
service. The synchronous JavaScript artifact includes TrueType, CFF, SFNT,
autofit, and grayscale rasterization without host file I/O.

```mermaid
flowchart LR
    Source["FreeType 2.14.1 sources"] --> Build["Emscripten 4.0.13"]
    Build --> Runtime["Synchronous JavaScript font runtime"]
```

## Runtime behavior

`src/font/runtime.js` gives each text render its own font instance and a heap
bounded to 64 MiB. Normal package builds bundle this committed artifact without
downloading or compiling C sources. See the [ImageMagick command guide](../../README.md)
for the image operations that use it.

## Reproduce the artifact

Rebuild from the unmodified [FreeType 2.14.1 source archive](https://download.savannah.gnu.org/releases/freetype/freetype-2.14.1.tar.xz)
and an installed Emscripten 4.0.13 compiler:

```sh
node packages/safe-bash-command-imagemagick/scripts/font/build.mjs path/to/freetype-2.14.1.tar.xz path/to/emcc
```

The script checks the archive SHA-256 and compiler version. Temporary build files
stay under the repository's `out` directory. After parsing the output and checking
for top-level awaits, the build removes Emscripten's unnecessary `async` factory
modifier. License notices remain embedded in the generated artifact and retained
beside it.
