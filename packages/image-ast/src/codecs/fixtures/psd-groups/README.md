These synthetic PSD controls contain a flat pixel layer, the same layer enclosed
by structural group dividers, and nested groups with two linked masked layers.
The controls use raw merged pixels and RLE layer channels.

`reference.json` records the raster dimensions and SHA-256 of each decoded RGBA
page from `@imagemagick/magick-wasm` 0.0.47 (ImageMagick 7.1.2-37), in native page
order. The composite hashes also match the supplied Pillow composite renders.
Structural group records are absent from the page list. Tests consume these
recorded results without running the reference decoder.
