# Portable font rendering

Put text into generated images without depending on a host font-rendering service. This bundled FreeType runtime supplies the glyph rasterization used by the ImageMagick command package, helping labels and captions remain part of the same portable image workflow.

Normal package builds reuse the committed JavaScript artifact, so consuming the renderer does not require a C compiler or a source download.

```mermaid
flowchart LR
    Input["Font data and text for an image label"] --> Action["Rasterize glyphs with bundled FreeType"]
    Action --> Result["Text pixels for the generated image"]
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
