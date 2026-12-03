`../gray16-subbyte.png` is ArtifexSoftware/ghostpdl's `libpng/contrib/testpngs/gray-16-1.8-tRNS.png` at commit `aa5e4d93b223eb4193e3d846a53cf0182aa8752e`:
https://raw.githubusercontent.com/ArtifexSoftware/ghostpdl/aa5e4d93b223eb4193e3d846a53cf0182aa8752e/libpng/contrib/testpngs/gray-16-1.8-tRNS.png

SHA256: `5b7b3179a4ad997f1d12ae020cb28536d89e71086118bd93e5774cd2de14e236`.
It contains all 65,536 opaque grayscale samples in a 256×256 image.

`depth{1,2,4,8}.png` are reference outputs from ImageMagick 7.1.2-32 Q16-HDRI:
`magick ../gray16-subbyte.png -depth N depthN.png`.
The tests compare PNG storage depth/color type and decoded RGBA16 samples.
