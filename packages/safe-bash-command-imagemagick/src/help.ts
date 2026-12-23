// Portable subset of the ImageMagick help layout, limited to implemented options.
export const magickHelp = `Usage: magick [input-options] input-file [operators] output-file

Image Settings:
  -alpha option            activate, deactivate, reset, or set the alpha channel
  -background color        background color
  -bordercolor color       border color
  -colorspace type         image colorspace
  -compose operator        set the image composite operator
  -compress type           pixel compression when writing an image
  -define format:option    set an image format option
  -delay value             delay between animation frames
  -density geometry        horizontal and vertical image density
  -depth value             image depth in bits
  -dispose method          animation layer disposal method
  -dither method           color reduction dithering method
  -endian type             byte order (MSB or LSB)
  -fill color              color for filling a graphic primitive
  -filter type             filter to use when resizing an image
  -font name               font for rendering text
  -fuzz distance           colors within this distance are considered equal
  -gravity type            placement of images and text
  -interpolate method      pixel color interpolation method
  -label string            assign a label to an image
  -limit type value        set a pixel cache resource limit
  -loop iterations         animation loop count
  -page geometry           image canvas size and location
  -pointsize value         font point size
  -quality value           image compression quality
  -size geometry           input image width and height
  -stroke color            graphic primitive stroke color
  -strokewidth value       graphic primitive stroke width
  -virtual-pixel method    pixels to use outside image bounds

Image Operators:
  -annotate geometry text  annotate the image with text
  -auto-level              adjust image color levels
  -auto-orient             orient the image using its orientation metadata
  -blur geometry           reduce image noise and detail
  -border geometry         surround the image with a border
  -colors value            reduce the number of image colors
  -draw string             draw a graphic primitive
  -extent geometry         set the image size
  -flip                    flip the image vertically
  -flop                    flip the image horizontally
  -gamma value             adjust gamma
  -grayscale method        convert the image to grayscale
  -negate                  replace pixels with their complementary colors
  -repage geometry         reset image canvas size and location
  -resize geometry         resize the image
  -rotate degrees          rotate the image
  -sample geometry         resize with pixel sampling
  -scale geometry          scale the image
  -sharpen geometry        sharpen the image
  -strip                   remove image profiles and comments
  -threshold value         threshold the image
  -thumbnail geometry      create a thumbnail
  -transparent color       make a color transparent
  -trim                    trim image edges

Image Channel Operators:
  -channel mask            select image channels
  -channel-fx expression   exchange, extract, or transfer image channels
  -separate                separate channels into grayscale images

Image Sequence Operators:
  -append                  append images vertically (+append horizontally)
  -coalesce                merge animation frames onto their canvases
  -combine                 combine grayscale images into color channels
  -composite               composite images using the selected operator
  -crop geometry           cut out a rectangular region of the image
  -flatten                 flatten an image sequence
  -layers method           optimize, merge, or compare image layers
  -write filename          write images to a file

Image Stack Operators:
  -clone indexes           clone images from the image sequence
  -delete indexes          delete images from the image sequence
  -insert index            insert the last image at an index
  -reverse                 reverse the image sequence
  -swap indexes            swap two images in the sequence

Miscellaneous Options:
  -help, --help, -h        print program options
  -list type               print supported arguments for an option type
  -version                 print version information

Geometry uses WIDTHxHEIGHT with optional +X+Y offsets or a percentage.
For example: magick input.png -resize 50% -rotate 90 output.png
Use a format prefix (png:output) or filename suffix (output.png) to select
an image format. Use '-' for standard input or output.
`;
