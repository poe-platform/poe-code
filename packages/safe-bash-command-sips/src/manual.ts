export const sipsManual = `.TH SIPS 1
.SH NAME
sips - scriptable image processing system
.SH SYNOPSIS
.B sips
[options] imagefile ...
.SH DESCRIPTION
Inspect and transform images in the caller's virtual filesystem.
This portable implementation supports image properties, resizing, cropping,
padding, rotation and format conversion.
.SH OPTIONS
.TP
.B -g, --getProperty key
Print an image property. Use all or allxml for all properties.
Property queries cannot be combined with image mutations.
.TP
.B -s, --setProperty key value
Set a supported image property, format, formatOptions or resolution.
.TP
.B -d, --deleteProperty key
Delete a supported image property.
.TP
.B -Z, --resampleHeightWidthMax size
Resize proportionally using the requested longest edge.
.TP
.B -z, --resampleHeightWidth height width
Resize to the requested dimensions.
.TP
.B --resampleWidth width
Resize proportionally to the requested width.
.TP
.B --resampleHeight height
Resize proportionally to the requested height.
.TP
.B -c, --cropToHeightWidth height width
Crop to the requested dimensions.
.TP
.B --cropOffset offsetY offsetX
Set the crop's top and left offsets.
.TP
.B -p, --padToHeightWidth height width
Pad to the requested dimensions.
.TP
.B --padColor hexColor
Set the padding color.
.TP
.B -r, --rotate degrees
Rotate clockwise.
.TP
.B -f, --flip horizontal|vertical
Flip the image.
.TP
.B -o, --out file-or-directory
Write modified images to this destination. Otherwise modify inputs in place.
.TP
.B -1, --oneLine
Print properties on one line per image.
.TP
.B --debug
Print format, dimensions and operation diagnostics to stderr.
This option alone does not modify images and can accompany property queries.
.TP
.B -h, --help
Show usage.
.TP
.B -H, --helpProperties
List property keys.
.TP
.B --formats
List supported formats.
.TP
.B -v, --version
Show the compatibility version.
.TP
.B --man
Print this manual in roff format.
.SH LIMITATIONS
JavaScript/Canvas execution (-j, --js) and Finder icons (-i, --addIcon)
are unsupported in this runtime. Scripts are not executed and images are
not changed by rejected requests.
.PP
ICC color management is unsupported, including profile matching, embedding,
extraction, validation, repair (--repair), tag editing, profile properties,
--deleteColorManagementProperties and --optimizeColorForSharing.
These operations return a nonzero status without changing files.
.PP
Image processing uses caller-backed storage and the caller's resource limits.
.SH EXIT STATUS
Zero indicates success. Nonzero indicates an invalid or unsupported request,
a failed input, a resource limit or a filesystem error.
`;
