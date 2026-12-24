# Reproduce the media codec runtime

Check how the media runtime shipped in an application was built. This recipe reconstructs it from pinned sources and a specified compiler, then compares the resulting bytes with the committed artifact.

Use it when distributing the runtime or investigating an artifact mismatch. Recorded inputs and build settings provide a reproducible starting point instead of requiring you to reconstruct the toolchain from an opaque binary.

```mermaid
flowchart LR
    Need["Committed runtime whose origin<br/>you need to check"] --> Work["Rebuild pinned sources with<br/>the recorded compiler"]
    Work --> Result["Compare the reproduced bytes<br/>with the shipped artifact"]
```

To reproduce the committed runtime, supply an installed Emscripten 4.0.13 compiler:

```sh
node packages/media-codecs/scripts/build.mjs /absolute/path/to/emcc
node packages/media-codecs/scripts/build-x264.mjs /absolute/path/to/emcc
```

The recipe validates the compiler version and all pinned sources and owned build
inputs, extracts the vendored source archives into a fresh repository `out`
directory, builds the static libraries and owned ABI, and checks that the result
matches the committed runtime byte for byte. It uses isolated compiler settings,
cache and temporary files; it neither installs a toolchain nor changes global
configuration. The build requires Node, Python compatible with Emscripten,
make, tar, pkg-config, Meson 1.10.0 and Ninja. Logs remain under `out` for inspection.
