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
export const stringMetadataTags = new Set(["Artist", "Copyright", "Title", "Author", "Subject", "Description", "ImageDescription", "Comment", "UserComment", "Creator", "CreatorTool", "Producer", "Software", "Make", "Model", "LensModel", "Keywords", "ModifyDate", "DateTimeOriginal", "CreateDate", "FileName", "Directory", "Category", "LastModifiedBy", "ContentStatus", "ContentType", "Identifier", "Language", "LastPrinted", "Application", "Company", "Manager", "Template", "TitlesOfParts", "PresentationFormat", "HyperlinkBase"]);
/** Independently admitted format/tag subset; this is not the full upstream catalog. */
const textChunks = Object.freeze(["tEXt", "iTXt"]);
const writeChunks: Readonly<Record<string, readonly string[]>> = Object.freeze({
  Artist: textChunks, Title: textChunks, Author: textChunks, Description: textChunks, ImageDescription: textChunks, Software: textChunks,
  Comment: textChunks, Copyright: textChunks, ModifyDate: Object.freeze(["tIME"]),
});
export const exiftoolRegistry = Object.freeze({
  version: 7,
  source: Object.freeze({ version: "13.59", commit: "2200871d9cef988051d2a99d67df3bda6cbb30a8", archiveSha256: "e1e2ad6c6fbf568afee5993ef8b2b91ab013d21698c9304e079e633ad82776f5" }),
  formats: Object.freeze({ PNG: Object.freeze({ reader: "header-uncompressed-text-time", writer: "selected-text-time" }), JPEG: Object.freeze({ reader: "frame-ifd0-text", writer: "ifd0-exififd-selected-tags" }) }),
  tags: Object.freeze([...Object.keys(writeChunks), ...Object.values(xmlMetadataTags).flat(), "ImageWidth", "ImageHeight", "BitDepth", "BitsPerSample", "ColorType", "FileName", "Directory", "FileSize", "FileTypeExtension", "FileType", "MIMEType", "ImageSize", "Subject", "Keywords", "Creator", "CreatorTool", "Producer", "CreateDate", "PDFVersion", "PageCount", "Make", "Model", "Orientation", "DateTime", "XResolution", "YResolution", "ResolutionUnit", "ExposureTime", "FNumber", "ISO", "DateTimeOriginal", "FocalLength", "LensModel", "UserComment"]),
  writeChunks,
  scalarShiftErrorGroups: Object.freeze({ Title: "XMP-xmp" } as Readonly<Record<string, string>>),
});
