import { iccTags, jpegMetadataTags } from "./jpeg-tags.js";
/** Container XML property names and their public selectors, including existing aliases. */
export const xmlMetadataTags: Readonly<Record<string, readonly string[]>> = Object.freeze({
  title: ["Title"], creator: ["Creator", "Author"], subject: ["Subject"], description: ["Description"],
  keywords: ["Keywords"], category: ["Category"], lastModifiedBy: ["LastModifiedBy"],
  revision: ["RevisionNumber"], contentStatus: ["ContentStatus"], contentType: ["ContentType"],
  identifier: ["Identifier"], language: ["Language"], version: ["Version"], lastPrinted: ["LastPrinted"],
  created: ["CreateDate"], "creation-date": ["CreateDate"], modified: ["ModifyDate"], date: ["ModifyDate"],
  Application: ["Application", "Software"], generator: ["Software"], AppVersion: ["AppVersion"],
  Company: ["Company"], Manager: ["Manager"], Template: ["Template"],
  TitlesOfParts: ["TitlesOfParts"], HeadingPairs: ["HeadingPairs"],
  Pages: ["Pages", "PageCount"], Words: ["Words"], Characters: ["Characters"],
  CharactersWithSpaces: ["CharactersWithSpaces"], Lines: ["Lines"], Paragraphs: ["Paragraphs"],
  PresentationFormat: ["PresentationFormat"], Slides: ["Slides"], Notes: ["Notes"],
  HiddenSlides: ["HiddenSlides"], MMClips: ["MMClips"], TotalTime: ["TotalEditTime"],
  DocSecurity: ["DocSecurity"], ScaleCrop: ["ScaleCrop"], LinksUpToDate: ["LinksUpToDate"],
  SharedDoc: ["SharedDoc"], HyperlinkBase: ["HyperlinkBase"], HyperlinksChanged: ["HyperlinksChanged"],
});
/** Text metadata must retain its type even when its contents look like JSON scalars. */
export const stringMetadataTags = new Set(["XMPToolkit", "ObjectName", "Headline", "By-line", "Caption-Abstract", "Artist", "Copyright", "Title", "Author", "Subject", "Description", "ImageDescription", "Comment", "UserComment", "Creator", "CreatorTool", "CreatorCity", "CreatorCountry", "Producer", "Software", "Make", "Model", "LensModel", "Keywords", "ModifyDate", "DateTimeOriginal", "CreateDate", "FileName", "ZipFileName", "Directory", "Category", "LastModifiedBy", "ContentStatus", "ContentType", "Identifier", "Language", "LastPrinted", "Application", "Company", "Manager", "Template", "TitlesOfParts", "PresentationFormat", "HyperlinkBase", "ProfileName", "ProfileDescription", "ProfileCopyright", "DeviceMfgDesc", "DeviceModelDesc"]);
/** Independently admitted format/tag subset; this is not the full upstream catalog. */
const textChunks = Object.freeze(["tEXt", "zTXt", "iTXt"]);
const writeChunks: Readonly<Record<string, readonly string[]>> = Object.freeze({
  Artist: textChunks, Title: textChunks, Author: textChunks, Description: textChunks, ImageDescription: textChunks, Software: textChunks,
  Comment: textChunks, Copyright: textChunks, ModifyDate: Object.freeze(["tIME"]),
  Orientation: Object.freeze(["eXIf"]),
});
export const exiftoolRegistry = Object.freeze({
  version: 8,
  source: Object.freeze({ version: "13.59", commit: "2200871d9cef988051d2a99d67df3bda6cbb30a8", archiveSha256: "e1e2ad6c6fbf568afee5993ef8b2b91ab013d21698c9304e079e633ad82776f5" }),
  formats: Object.freeze({
    BMP: Object.freeze({ extensions: Object.freeze(["BMP"]), description: "Windows bitmap (V3)", reader: "dib-header-dimensions" }),
    DJVU: Object.freeze({ extensions: Object.freeze(["DJV", "DJVU"]), description: "DjVu single-page image", reader: "info-header" }),
    DOCX: Object.freeze({ extensions: Object.freeze(["DOCX"]), description: "Office Open XML document", reader: "selected-zip-metadata" }),
    EPUB: Object.freeze({ extensions: Object.freeze(["EPUB"]), description: "Electronic Publication", reader: "selected-zip-metadata" }),
    GIF: Object.freeze({ extensions: Object.freeze(["GIF"]), description: "Graphics Interchange Format", reader: "logical-screen-dimensions" }),
    J2C: Object.freeze({ extensions: Object.freeze(["J2C", "J2K", "JPC"]), description: "JPEG 2000 (raw codestream)", reader: "siz-header-dimensions" }),
    JPEG2000: Object.freeze({ extensions: Object.freeze(["JP2", "JPEG2000"]), description: "JPEG 2000 (boxed JP2)", reader: "image-header-dimensions" }),
    JPEG: Object.freeze({ extensions: Object.freeze(["JPEG", "JPG"]), description: "Joint Photographic Experts Group", reader: "frame-exif-gps-makernotes-iptc-xmp-icc-thumbnail", writer: "ifd0-exififd-selected-tags" }),
    ODP: Object.freeze({ extensions: Object.freeze(["ODP"]), description: "OpenDocument Presentation", reader: "selected-zip-metadata" }),
    ODS: Object.freeze({ extensions: Object.freeze(["ODS"]), description: "OpenDocument Spreadsheet", reader: "selected-zip-metadata" }),
    ODT: Object.freeze({ extensions: Object.freeze(["ODT"]), description: "OpenDocument Text", reader: "selected-zip-metadata" }),
    PBM: Object.freeze({ extensions: Object.freeze(["PBM"]), description: "Portable bitmap (binary)", reader: "netpbm-header-dimensions" }),
    PCX: Object.freeze({ extensions: Object.freeze(["PCX"]), description: "PC Paintbrush image", reader: "header-dimensions" }),
    PDF: Object.freeze({ extensions: Object.freeze(["PDF"]), description: "Portable Document Format", reader: "selected-info-xmp", writer: "selected-info-xmp" }),
    PGM: Object.freeze({ extensions: Object.freeze(["PGM"]), description: "Portable graymap (binary)", reader: "netpbm-header-dimensions" }),
    PNG: Object.freeze({ extensions: Object.freeze(["PNG"]), description: "Portable Network Graphics", reader: "header-density-gamma-chromaticities-srgb-background-text-time-exif-xmp-icc", writer: "selected-text-time-exif-orientation" }),
    PPM: Object.freeze({ extensions: Object.freeze(["PPM"]), description: "Portable pixmap (binary)", reader: "netpbm-header-dimensions" }),
    PPTX: Object.freeze({ extensions: Object.freeze(["PPTX"]), description: "Office Open XML presentation", reader: "selected-zip-metadata" }),
    TIFF: Object.freeze({ extensions: Object.freeze(["TIF", "TIFF"]), description: "Tagged Image File Format", reader: "ifd0-exififd-selected-tags", writer: "append-selected-exif-tags" }),
    WEBP: Object.freeze({ extensions: Object.freeze(["WEBP"]), description: "WebP image", reader: "selected-riff-metadata" }),
    XLSX: Object.freeze({ extensions: Object.freeze(["XLSX"]), description: "Office Open XML spreadsheet", reader: "selected-zip-metadata" }),
    XMP: Object.freeze({ extensions: Object.freeze(["XMP"]), description: "Extensible Metadata Platform", reader: "selected-rdf-properties", writer: "selected-rdf-properties" }),
  }),
  tags: Object.freeze([...jpegMetadataTags, ...Object.keys(writeChunks), ...Object.values(xmlMetadataTags).flat(), "DjVuVersion", "SpatialResolution", "ZipCompression", "WebP_Flags", "ImageWidth", "ImageHeight", "BitDepth", "Gamma", "BitsPerSample", "ColorType", "BackgroundColor", "Filter", "Interlace", "SRGBRendering", "WhitePointX", "WhitePointY", "RedX", "RedY", "GreenX", "GreenY", "BlueX", "BlueY", "SignificantBits", "PixelsPerUnitX", "PixelsPerUnitY", "PixelUnits", "SubjectUnits", "SubjectPixelWidth", "SubjectPixelHeight", "ImageOffset", "FileName", "ZipFileName", "Directory", "FileSize", "FileTypeExtension", "FileType", "MIMEType", "ImageSize", "Subject", "Keywords", "Creator", "CreatorTool", "Producer", "CreateDate", "PDFVersion", "PageCount", "Make", "Model", "Orientation", "DateTime", "XResolution", "YResolution", "ResolutionUnit", "ExposureTime", "FNumber", "ISO", "DateTimeOriginal", "FocalLength", "LensModel", "UserComment", "ProfileName", "ProfileDescription", "ProfileCopyright", "DeviceMfgDesc", "DeviceModelDesc", "ICC_Profile"]),
  writeChunks,
  scalarShiftErrorGroups: Object.freeze({ Title: "XMP-xmp", FocalLength: "ExifIFD" } as Readonly<Record<string, string>>),
});

/** Language-qualified PNG and ICC text retains the tag name and language suffix. */
export function metadataTagName(name: string): string | undefined {
  const known = exiftoolRegistry.tags.find(tag => tag.toLowerCase() === name.toLowerCase());
  if (known) return known;
  const separator = name.indexOf("-");
  if (separator < 1) return undefined;
  const base = [...Object.values(iccTags), ...Object.keys(writeChunks).filter(tag => writeChunks[tag] === textChunks)]
    .find(tag => tag.toLowerCase() === name.slice(0, separator).toLowerCase());
  const language = name.slice(separator + 1);
  if (!base || !language || language.split("-").some(part => !part || [...part].some(char => !(char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9")))) return undefined;
  return base + "-" + language;
}
