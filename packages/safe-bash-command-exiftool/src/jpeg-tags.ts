// TIFF/EXIF 2.32, GPS 2.3 and IPTC IIM names used by ExifTool 13.59.
export const exifTags: Readonly<Record<number, string>> = {
  0xc4a5: "PrintIM",
  0x00fe: "SubfileType", 0x0100: "ImageWidth", 0x0101: "ImageHeight", 0x0102: "BitsPerSample",
  0x0103: "Compression", 0x0106: "PhotometricInterpretation", 0x010d: "DocumentName",
  0x010e: "ImageDescription", 0x010f: "Make", 0x0110: "Model", 0x0112: "Orientation",
  0x0115: "SamplesPerPixel", 0x011a: "XResolution", 0x011b: "YResolution", 0x011c: "PlanarConfiguration",
  0x0128: "ResolutionUnit", 0x012d: "TransferFunction", 0x0131: "Software", 0x0132: "ModifyDate",
  0x013b: "Artist", 0x013c: "HostComputer", 0x013e: "WhitePoint", 0x013f: "PrimaryChromaticities",
  0x0201: "ThumbnailOffset", 0x0202: "ThumbnailLength", 0x0211: "YCbCrCoefficients",
  0x0212: "YCbCrSubSampling", 0x0213: "YCbCrPositioning", 0x0214: "ReferenceBlackWhite",
  0x4746: "Rating", 0x4749: "RatingPercent", 0x8298: "Copyright", 0x829a: "ExposureTime",
  0x829d: "FNumber", 0x8822: "ExposureProgram", 0x8824: "SpectralSensitivity", 0x8827: "ISO",
  0x8828: "OECF", 0x8830: "SensitivityType", 0x8831: "StandardOutputSensitivity",
  0x8832: "RecommendedExposureIndex", 0x8833: "ISOSpeed", 0x8834: "ISOSpeedLatitudeyyy",
  0x8835: "ISOSpeedLatitudezzz", 0x9000: "ExifVersion", 0x9003: "DateTimeOriginal", 0x9004: "CreateDate",
  0x9010: "OffsetTime", 0x9011: "OffsetTimeOriginal", 0x9012: "OffsetTimeDigitized",
  0x9101: "ComponentsConfiguration", 0x9102: "CompressedBitsPerPixel", 0x9201: "ShutterSpeedValue",
  0x9202: "ApertureValue", 0x9203: "BrightnessValue", 0x9204: "ExposureCompensation",
  0x9205: "MaxApertureValue", 0x9206: "SubjectDistance", 0x9207: "MeteringMode", 0x9208: "LightSource",
  0x9209: "Flash", 0x920a: "FocalLength", 0x920b: "FlashEnergy", 0x9214: "SubjectArea", 0x927c: "MakerNote",
  0x9286: "UserComment", 0x9290: "SubSecTime", 0x9291: "SubSecTimeOriginal", 0x9292: "SubSecTimeDigitized",
  0x9400: "AmbientTemperature", 0x9401: "Humidity", 0x9402: "Pressure", 0x9403: "WaterDepth",
  0x9404: "Acceleration", 0x9405: "CameraElevationAngle", 0x9c9b: "XPTitle", 0x9c9c: "XPComment",
  0x9c9d: "XPAuthor", 0x9c9e: "XPKeywords", 0x9c9f: "XPSubject", 0xa000: "FlashpixVersion",
  0xa001: "ColorSpace", 0xa002: "ExifImageWidth", 0xa003: "ExifImageHeight", 0xa004: "RelatedSoundFile",
  0xa20b: "FlashEnergy", 0xa20c: "SpatialFrequencyResponse", 0xa20e: "FocalPlaneXResolution",
  0xa20f: "FocalPlaneYResolution", 0xa210: "FocalPlaneResolutionUnit", 0xa214: "SubjectLocation",
  0xa215: "ExposureIndex", 0xa217: "SensingMethod", 0xa300: "FileSource", 0xa301: "SceneType",
  0xa302: "CFAPattern", 0xa401: "CustomRendered", 0xa402: "ExposureMode", 0xa403: "WhiteBalance",
  0xa404: "DigitalZoomRatio", 0xa405: "FocalLengthIn35mmFormat", 0xa406: "SceneCaptureType",
  0xa407: "GainControl", 0xa408: "Contrast", 0xa409: "Saturation", 0xa40a: "Sharpness",
  0xa40b: "DeviceSettingDescription", 0xa40c: "SubjectDistanceRange", 0xa420: "ImageUniqueID",
  0xa430: "OwnerName", 0xa431: "SerialNumber", 0xa432: "LensInfo", 0xa433: "LensMake",
  0xa434: "LensModel", 0xa435: "LensSerialNumber", 0xa460: "CompositeImage",
  0xa461: "CompositeImageCount", 0xa462: "CompositeImageExposureTimes", 0xa500: "Gamma",
};
export const gpsTags: Readonly<Record<number, string>> = Object.fromEntries([
  "GPSVersionID", "GPSLatitudeRef", "GPSLatitude", "GPSLongitudeRef", "GPSLongitude", "GPSAltitudeRef",
  "GPSAltitude", "GPSTimeStamp", "GPSSatellites", "GPSStatus", "GPSMeasureMode", "GPSDOP", "GPSSpeedRef",
  "GPSSpeed", "GPSTrackRef", "GPSTrack", "GPSImgDirectionRef", "GPSImgDirection", "GPSMapDatum",
  "GPSDestLatitudeRef", "GPSDestLatitude", "GPSDestLongitudeRef", "GPSDestLongitude", "GPSDestBearingRef",
  "GPSDestBearing", "GPSDestDistanceRef", "GPSDestDistance", "GPSProcessingMethod", "GPSAreaInformation",
  "GPSDateStamp", "GPSDifferential", "GPSHPositioningError",
].map((name, id) => [id, name]));
export const interopTags: Readonly<Record<number, string>> = {
  1: "InteropIndex", 2: "InteropVersion", 0x1000: "RelatedImageFileFormat", 0x1001: "RelatedImageWidth", 0x1002: "RelatedImageHeight",
};
export const canonTags: Readonly<Record<number, string>> = {
  6: "CanonImageType", 7: "CanonFirmwareVersion", 8: "FileNumber", 9: "OwnerName", 12: "SerialNumber",
  13: "CanonCameraInfo", 16: "CanonModelID", 21: "SerialNumberFormat", 30: "ThumbnailImageValidArea",
  35: "Categories", 38: "CanonAFInfo2", 149: "LensModel", 150: "InternalSerialNumber",
};
export const canonSettingsTags: Readonly<Record<number, string>> = {
  1: "MacroMode", 2: "SelfTimer", 3: "Quality", 4: "CanonFlashMode", 5: "ContinuousDrive", 7: "FocusMode",
  10: "CanonImageSize", 11: "EasyMode", 12: "DigitalZoom", 13: "Contrast", 14: "Saturation", 15: "Sharpness",
  17: "MeteringMode", 18: "FocusRange", 19: "AFPoint", 20: "CanonExposureMode", 22: "LensType",
  23: "MaxFocalLength", 24: "MinFocalLength", 25: "FocalUnits",
};
export const nikonTags: Readonly<Record<number, string>> = {
  1: "MakerNoteVersion", 2: "ISO", 3: "ColorMode", 4: "Quality", 5: "WhiteBalance", 6: "Sharpness",
  7: "FocusMode", 8: "FlashSetting", 9: "FlashType", 0xb: "WhiteBalanceFineTune", 0xc: "WB_RBLevels",
  0xd: "ProgramShift", 0xe: "ExposureDifference", 0xf: "ISOSelection", 0x12: "FlashExposureComp",
  0x1d: "SerialNumber", 0x1e: "ColorSpace", 0x83: "LensType", 0x84: "Lens", 0x85: "ManualFocusDistance",
  0x86: "DigitalZoom", 0x87: "FlashMode", 0xa7: "ShutterCount", 0xa9: "ImageOptimization",
  0xaa: "Saturation", 0xab: "VariProgram", 0xb0: "MultiExposure", 0xb1: "HighISONoiseReduction",
};
export const fujiTags: Readonly<Record<number, string>> = {
  0: "Version", 0x10: "InternalSerialNumber", 0x1000: "Quality", 0x1001: "Sharpness", 0x1002: "WhiteBalance",
  0x1003: "Saturation", 0x1004: "Contrast", 0x1010: "FujiFlashMode", 0x1011: "FlashExposureComp",
  0x1020: "Macro", 0x1021: "FocusMode", 0x1030: "SlowSync", 0x1031: "PictureMode",
  0x1100: "AutoBracketing", 0x1101: "SequenceNumber", 0x1300: "BlurWarning", 0x1301: "FocusWarning",
  0x1302: "ExposureWarning", 0x1400: "DynamicRange", 0x1401: "FilmMode", 0x1438: "ImageCount",
};
export const iptcTags: Readonly<Record<number, string>> = {
  0: "ApplicationRecordVersion", 3: "ObjectTypeReference", 4: "ObjectAttributeReference", 5: "ObjectName",
  7: "EditStatus", 10: "Urgency", 12: "SubjectReference", 15: "Category", 20: "SupplementalCategories",
  22: "FixtureIdentifier", 25: "Keywords", 26: "ContentLocationCode", 27: "ContentLocationName",
  30: "ReleaseDate", 35: "ReleaseTime", 37: "ExpirationDate", 38: "ExpirationTime", 40: "SpecialInstructions",
  42: "ActionAdvised", 45: "ReferenceService", 47: "ReferenceDate", 50: "ReferenceNumber", 55: "DateCreated",
  60: "TimeCreated", 62: "DigitalCreationDate", 63: "DigitalCreationTime", 65: "OriginatingProgram",
  70: "ProgramVersion", 75: "ObjectCycle", 80: "By-line", 85: "By-lineTitle", 90: "City",
  92: "Sub-location", 95: "Province-State", 100: "Country-PrimaryLocationCode", 101: "Country-PrimaryLocationName",
  103: "OriginalTransmissionReference", 105: "Headline", 110: "Credit", 115: "Source", 116: "CopyrightNotice",
  118: "Contact", 120: "Caption-Abstract", 122: "Writer-Editor", 130: "ImageType", 131: "ImageOrientation",
};
export const xmpTags: Readonly<Record<string, string>> = {
  title: "Title", creator: "Creator", description: "Description", rights: "Rights", subject: "Subject",
  format: "Format", identifier: "Identifier", language: "Language", publisher: "Publisher", relation: "Relation",
  source: "Source", type: "Type", coverage: "Coverage", date: "Date",
};
export const iccTags: Readonly<Record<string, string>> = {
  desc: "ProfileDescription", cprt: "ProfileCopyright", dmnd: "DeviceMfgDesc", dmdd: "DeviceModelDesc",

};
export const stimTags: Readonly<Record<number, string>> = { 2: "ImageArrangement" };
export const flashPixTags: Readonly<Record<number, string>> = {
  1: "CodePage", 2: "Title", 3: "Subject", 4: "Author", 5: "Keywords", 6: "Comments",
  7: "Template", 8: "LastModifiedBy", 9: "RevisionNumber", 14: "Pages", 15: "Words", 16: "Characters", 18: "Software",
};
export const kodakMetaTags: Readonly<Record<number, string>> = { 0xc359: "FrameNumber" };
export const jpegMetadataTags = [
  ...Object.values(flashPixTags),
  "CanonVRD",
  "Condition",
  ...Object.values(kodakMetaTags),
  ...Object.values(stimTags),
  "Rotation",
  "PrintIMVersion",
  "GlobalAngle", "GlobalAltitude",
  "SPIFFVersion", "ProfileID",
  "DisplayedUnitsX", "DisplayedUnitsY",
  "XMPToolkit",
  "CreatorContactInfo", "CreatorCity", "CreatorCountry",
  "APP14Flags0", "APP14Flags1",
  "ColorTransform",
  "DCTEncodeVersion",
  "ColorComponents",
  "CopyrightFlag",
  "EncodingProcess",
  "JFIFVersion",
  ...Object.values(exifTags), ...Object.values(gpsTags), ...Object.values(interopTags), ...Object.values(canonTags),
  ...Object.values(canonSettingsTags), ...Object.values(nikonTags), ...Object.values(fujiTags), ...Object.values(iptcTags), ...Object.values(xmpTags),
  ...Object.values(iccTags), "ThumbnailImage", "ICC_Profile", "XMP", "ProfileCMMType", "ProfileVersion",
  "ProfileClass", "ColorSpaceData", "ProfileConnectionSpace", "ProfileDateTime", "ProfileFileSignature",
  "PrimaryPlatform", "DeviceManufacturer", "DeviceModel", "RenderingIntent", "ConnectionSpaceIlluminant", "ProfileCreator",
  "MetadataDate", "Label", "Marked", "WebStatement", "UsageTerms", "AuthorsPosition", "CaptionWriter", "Instructions",
];
