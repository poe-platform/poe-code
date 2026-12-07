//! Bounded camera EXIF for edited, orientation-normalized sRGB pixels.
//! Rebuild directories from descriptive fields: never retain thumbnails, maker
//! notes, image offsets, source profiles, or arbitrary private TIFF payloads.
use crate::{image_header, png};
mod iptc;
mod uri;
mod xmp;

const MAX_METADATA: usize = 1024 * 1024;
const MAX_EXIF: usize = 65527; // One JPEG APP1 payload, excluding Exif\0\0.
const INVALID: &str = "Invalid photo metadata";
const BUDGET: &str = "Photo metadata exceeds the size limit";
const XMP_JPEG: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";

struct Field {
    tag: u16,
    kind: u16,
    value: Vec<u8>,
}
fn size(kind: u16) -> usize {
    match kind {
        1 | 2 | 7 => 1,
        3 => 2,
        4 | 9 | 11 => 4,
        5 | 10 | 12 => 8,
        _ => 0,
    }
}
fn set(fields: &mut Vec<Field>, tag: u16, kind: u16, value: Vec<u8>) {
    fields.retain(|f| f.tag != tag);
    fields.push(Field { tag, kind, value });
}
fn number(fields: &[Field], tag: u16) -> Option<u32> {
    let f = fields.iter().find(|f| f.tag == tag)?;
    match (f.kind, f.value.as_slice()) {
        (3, [a, b]) => Some(u16::from_le_bytes([*a, *b]).into()),
        (4, [a, b, c, d]) => Some(u32::from_le_bytes([*a, *b, *c, *d])),
        _ => None,
    }
}
fn descriptive(tag: u16) -> bool {
    matches!(
        tag,
        269..=272 | 274 | 282 | 283 | 296 | 305 | 306 | 315 | 316 | 33432 | 18246 | 18249 | 40091..=40095 | 700 | 33723
    )
}
fn camera(tag: u16) -> bool {
    matches!(tag,33434 | 33437 | 34850 | 34852 | 34855 | 34864..=34869 | 36864 | 36867 | 36868 | 36880..=36882 |
        37122 | 37377..=37386 | 37396 | 37510 | 37520..=37522 | 40960..=40963 | 41483 | 41486..=41488 |
        41492 | 41493 | 41495 | 41728..=41730 | 41985..=41996 | 42016 | 42032..=42037 | 42240 | 42080..=42082)
}
struct Tiff<'a> {
    bytes: &'a [u8],
    little: bool,
}
impl<'a> Tiff<'a> {
    fn new(bytes: &'a [u8]) -> Result<Self, &'static str> {
        let little = match bytes.get(..4) {
            Some(b"II*\0") => true,
            Some(b"MM\0*") => false,
            _ => return Err(INVALID),
        };
        Ok(Self { bytes, little })
    }
    fn u16(&self, at: usize) -> Result<u16, &'static str> {
        let value = self
            .bytes
            .get(at..)
            .and_then(|b| b.get(..2))
            .ok_or(INVALID)?
            .try_into()
            .unwrap();
        Ok(if self.little {
            u16::from_le_bytes(value)
        } else {
            u16::from_be_bytes(value)
        })
    }
    fn u32(&self, at: usize) -> Result<u32, &'static str> {
        let value = self
            .bytes
            .get(at..)
            .and_then(|b| b.get(..4))
            .ok_or(INVALID)?
            .try_into()
            .unwrap();
        Ok(if self.little {
            u32::from_le_bytes(value)
        } else {
            u32::from_be_bytes(value)
        })
    }
    fn fields(
        &self,
        offset: usize,
        keep: impl Fn(u16) -> bool,
        remaining: &mut usize,
    ) -> Result<Vec<Field>, &'static str> {
        if offset < 8 {
            return Err(INVALID);
        }
        let count = usize::from(self.u16(offset)?);
        let end = offset.checked_add(2 + count * 12 + 4).ok_or(INVALID)?;
        if end > self.bytes.len() {
            return Err(INVALID);
        }
        let mut fields = Vec::new();
        for i in 0..count {
            let at = offset + 2 + i * 12;
            let tag = self.u16(at)?;
            if !keep(tag) {
                continue;
            }
            if fields.iter().any(|f: &Field| f.tag == tag) {
                return Err(INVALID);
            }
            let kind = self.u16(at + 2)?;
            let unit = size(kind);
            if unit == 0 {
                return Err(INVALID);
            }
            let len = (self.u32(at + 4)? as usize)
                .checked_mul(unit)
                .ok_or(BUDGET)?;
            if len == 0 {
                continue;
            }
            // Count field storage too, so thousands of tiny entries stay bounded.
            *remaining = remaining
                .checked_sub(len.checked_add(12).ok_or(BUDGET)?)
                .ok_or(BUDGET)?;
            let value_at = if len <= 4 {
                at + 8
            } else {
                self.u32(at + 8)? as usize
            };
            let mut value = self
                .bytes
                .get(value_at..)
                .and_then(|b| b.get(..len))
                .ok_or(INVALID)?
                .to_vec();
            // XMP and IPTC are byte packets even in legacy LONG-valued TIFF fields.
            if !self.little && !matches!(tag, 700 | 33723) {
                let word = match kind {
                    3 => 2,
                    4 | 5 | 9 | 10 | 11 => 4,
                    12 => 8,
                    _ => 1,
                };
                for part in value.chunks_exact_mut(word) {
                    part.reverse();
                }
            }
            fields.push(Field {
                tag,
                kind: match tag {
                    700 => 1,
                    33723 => 7,
                    _ => kind,
                },
                value,
            });
        }
        Ok(fields)
    }
}
#[derive(Default)]
struct Photo {
    primary: Vec<Field>,
    camera: Vec<Field>,
    gps: Vec<Field>,
}
impl Photo {
    fn parse(bytes: &[u8], limit: usize) -> Result<Self, &'static str> {
        let tiff = Tiff::new(bytes.strip_prefix(b"Exif\0\0").unwrap_or(bytes))?;
        let mut remaining = limit.min(MAX_METADATA).checked_sub(26).ok_or(BUDGET)?;
        let mut primary = tiff.fields(
            tiff.u32(4)? as usize,
            |tag| descriptive(tag) || matches!(tag, 34665 | 34853),
            &mut remaining,
        )?;
        let camera = match number(&primary, 34665) {
            Some(offset) => tiff.fields(offset as usize, camera, &mut remaining)?,
            None => Vec::new(),
        };
        let gps = match number(&primary, 34853) {
            Some(offset) => tiff.fields(offset as usize, |tag| tag <= 31, &mut remaining)?,
            None => Vec::new(),
        };
        primary.retain(|f| !matches!(f.tag, 34665 | 34853));
        Ok(Self {
            primary,
            camera,
            gps,
        })
    }
    fn density(&mut self, x: u32, y: u32, unit: u16, denominator: u32) {
        if self.primary.iter().any(|f| matches!(f.tag, 282 | 283)) {
            return;
        }
        for (tag, value) in [(282, x), (283, y)] {
            let mut data = value.to_le_bytes().to_vec();
            data.extend(denominator.to_le_bytes());
            self.primary.push(Field {
                tag,
                kind: 5,
                value: data,
            });
        }
        self.primary.push(Field {
            tag: 296,
            kind: 3,
            value: unit.to_le_bytes().to_vec(),
        });
    }
    fn resolution(&self) -> Option<(f64, f64)> {
        let unit = number(&self.primary, 296).unwrap_or(2);
        if !matches!(unit, 2 | 3) {
            return None;
        }
        let read = |tag| {
            let field = self
                .primary
                .iter()
                .find(|f| f.tag == tag && f.kind == 5 && f.value.len() == 8)?;
            let n = u32::from_le_bytes(field.value[..4].try_into().unwrap());
            let d = u32::from_le_bytes(field.value[4..].try_into().unwrap());
            (n > 0 && d > 0)
                .then(|| f64::from(n) / f64::from(d) * if unit == 3 { 2.54 } else { 1. })
        };
        Some((read(282)?, read(283)?))
    }
    fn normalized(&mut self, width: u32, height: u32, gps: bool) {
        set(&mut self.primary, 274, 3, 1u16.to_le_bytes().to_vec());
        set(&mut self.camera, 40961, 3, 1u16.to_le_bytes().to_vec()); // sRGB after canvas normalization.
        for (tag, value) in [(40962, width), (40963, height)] {
            set(&mut self.camera, tag, 4, value.to_le_bytes().to_vec());
        }
        // CompressedBitsPerPixel describes the old encoding, not the camera.
        self.camera.retain(|f| f.tag != 37122);
        if !gps {
            self.gps.clear();
        }
    }
    fn swap_resolution(&mut self) {
        for field in &mut self.primary {
            field.tag = match field.tag {
                282 => 283,
                283 => 282,
                tag => tag,
            };
        }
    }
    fn empty(&self) -> bool {
        self.primary.is_empty() && self.camera.is_empty() && self.gps.is_empty()
    }
    fn append(mut self, output: &mut Vec<u8>, limit: usize) -> Result<(), &'static str> {
        let start = output.len();
        if !self.camera.is_empty() {
            set(&mut self.primary, 34665, 4, vec![0; 4]);
        }
        if !self.gps.is_empty() {
            set(&mut self.primary, 34853, 4, vec![0; 4]);
        }
        for fields in [&mut self.primary, &mut self.camera, &mut self.gps] {
            fields.sort_by_key(|f| f.tag);
        }
        let camera_at = start + 6 + self.primary.len() * 12;
        let gps_at = camera_at
            + if self.camera.is_empty() {
                0
            } else {
                6 + self.camera.len() * 12
            };
        let values_at = gps_at
            + if self.gps.is_empty() {
                0
            } else {
                6 + self.gps.len() * 12
            };
        let total = values_at
            + [&self.primary, &self.camera, &self.gps]
                .into_iter()
                .flatten()
                .filter(|f| f.value.len() > 4)
                .map(|f| (f.value.len() + 1) & !1)
                .sum::<usize>();
        if total > limit || total - start > MAX_METADATA - 8 || total > u32::MAX as usize {
            return Err(BUDGET);
        }
        if !self.camera.is_empty() {
            set(
                &mut self.primary,
                34665,
                4,
                (camera_at as u32).to_le_bytes().to_vec(),
            );
        }
        if !self.gps.is_empty() {
            set(
                &mut self.primary,
                34853,
                4,
                (gps_at as u32).to_le_bytes().to_vec(),
            );
        }
        self.primary.sort_by_key(|f| f.tag);
        output.reserve_exact(total - start);
        output.resize(total, 0);
        let mut value_at = values_at;
        for (at, fields) in [
            (start, &self.primary),
            (camera_at, &self.camera),
            (gps_at, &self.gps),
        ] {
            if fields.is_empty() {
                continue;
            }
            output[at..at + 2].copy_from_slice(&(fields.len() as u16).to_le_bytes());
            for (i, f) in fields.iter().enumerate() {
                let entry = at + 2 + i * 12;
                output[entry..entry + 2].copy_from_slice(&f.tag.to_le_bytes());
                output[entry + 2..entry + 4].copy_from_slice(&f.kind.to_le_bytes());
                output[entry + 4..entry + 8]
                    .copy_from_slice(&((f.value.len() / size(f.kind)) as u32).to_le_bytes());
                if f.value.len() <= 4 {
                    output[entry + 8..entry + 8 + f.value.len()].copy_from_slice(&f.value);
                } else {
                    output[entry + 8..entry + 12].copy_from_slice(&(value_at as u32).to_le_bytes());
                    output[value_at..value_at + f.value.len()].copy_from_slice(&f.value);
                    value_at += (f.value.len() + 1) & !1;
                }
            }
        }
        Ok(())
    }
    fn encode(self, limit: usize) -> Result<Vec<u8>, &'static str> {
        if self.empty() {
            return Ok(Vec::new());
        }
        let mut bytes = b"II*\0\x08\0\0\0".to_vec();
        self.append(&mut bytes, limit.min(MAX_METADATA))?;
        Ok(bytes)
    }
}
fn jpeg_segments(
    bytes: &[u8],
    mut visit: impl FnMut(u8, usize, usize) -> Result<(), &'static str>,
) -> Result<usize, &'static str> {
    if !bytes.starts_with(b"\xff\xd8") {
        return Err(INVALID);
    }
    let mut at = 2;
    while at < bytes.len() {
        let start = at;
        if bytes[at] != 255 {
            return Err(INVALID);
        }
        while bytes.get(at) == Some(&255) {
            at += 1;
        }
        let marker = *bytes.get(at).ok_or(INVALID)?;
        at += 1;
        if matches!(marker, 0xda | 0xd9) {
            return Ok(start);
        }
        if marker == 0 || marker == 0xd8 {
            return Err(INVALID);
        }
        if matches!(marker, 1 | 0xd0..=0xd7) {
            visit(marker, start, at)?;
            continue;
        }
        let len =
            u16::from_be_bytes(bytes.get(at..at + 2).ok_or(INVALID)?.try_into().unwrap()) as usize;
        if len < 2 || len > bytes.len() - at {
            return Err(INVALID);
        }
        visit(marker, at + 2, at + len)?;
        at += len;
    }
    Err(INVALID)
}
fn png_chunks(
    bytes: &[u8],
    mut visit: impl FnMut(&[u8], &[u8], usize, usize) -> Result<(), &'static str>,
) -> Result<(), &'static str> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(INVALID);
    }
    let mut at = 8;
    while let Some(header) = bytes.get(at..).and_then(|b| b.get(..8)) {
        let len = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        let end = at
            .checked_add(12)
            .and_then(|n| n.checked_add(len))
            .filter(|&n| n <= bytes.len())
            .ok_or(INVALID)?;
        visit(&header[4..], &bytes[at + 8..end - 4], at, end)?;
        if &header[4..] == b"IEND" {
            return Ok(());
        }
        at = end;
    }
    Err(INVALID)
}
fn packet(slot: &mut Option<Vec<u8>>, data: &[u8], limit: usize) -> Result<(), &'static str> {
    if data.len() > limit.min(MAX_METADATA) {
        return Err(BUDGET);
    }
    if slot.is_some() {
        return Err(INVALID);
    }
    *slot = Some(data.to_vec());
    Ok(())
}

fn replaced_chunk(kind: &[u8], data: &[u8]) -> bool {
    matches!(kind, b"eXIf" | b"pHYs")
        || (matches!(kind, b"iTXt" | b"tEXt" | b"zTXt")
            && (data.starts_with(b"XML:com.adobe.xmp\0")
                || data.starts_with(b"Raw profile type iptc\0")))
}

fn text_chunk(
    kind: &[u8],
    data: &[u8],
    limit: usize,
) -> Result<Option<(u16, Vec<u8>)>, &'static str> {
    let Some(at) = data.iter().position(|&b| b == 0) else {
        return Ok(None);
    };
    let tag = match &data[..at] {
        b"XML:com.adobe.xmp" => 700,
        b"Raw profile type iptc" => 33723,
        _ => return Ok(None),
    };
    let mut text = &data[at + 1..];
    let compressed = if kind == b"iTXt" {
        let header = text
            .get(..2)
            .filter(|b| b[0] <= 1 && b[1] == 0)
            .ok_or(INVALID)?;
        let compressed = header[0] == 1;
        text = &text[2..];
        for _ in 0..2 {
            let end = text.iter().position(|&b| b == 0).ok_or(INVALID)?;
            text = &text[end + 1..];
        }
        compressed
    } else if kind == b"zTXt" {
        if text.first() != Some(&0) {
            return Err(INVALID);
        }
        text = &text[1..];
        true
    } else {
        false
    };
    let budget = if tag == 33723 {
        limit.min(MAX_EXIF) * 2 + 256
    } else {
        limit.min(MAX_METADATA)
    };
    let decoded;
    if compressed {
        let header = text.get(..2).ok_or(INVALID)?;
        if text.len() < 6
            || header[0] & 15 != 8
            || header[0] >> 4 > 7
            || header[1] & 32 != 0
            || u16::from_be_bytes([header[0], header[1]]) % 31 != 0
        {
            return Err(INVALID);
        }
        let (bytes, used) =
            crate::inflate::inflate_raw_bounded(&text[2..], budget).map_err(|_| INVALID)?;
        if used != text.len() - 6
            || png::adler32(&bytes)
                != u32::from_be_bytes(text[text.len() - 4..].try_into().unwrap())
        {
            return Err(INVALID);
        }
        decoded = bytes;
        text = &decoded;
    }
    if text.len() > budget {
        return Err(BUDGET);
    }
    Ok(Some((
        tag,
        if tag == 33723 {
            iptc::raw_profile(text, limit.min(MAX_EXIF))?
        } else {
            text.to_vec()
        },
    )))
}

/// Read bounded EXIF, XMP, IPTC and physical resolution.
/// Unsupported containers return no metadata. Malformed supported metadata is an
/// error; callers may still offer a pixel-only edit without silently claiming retention.
pub fn read(source: &[u8], limit: usize) -> Result<Vec<u8>, &'static str> {
    let mut photo = Photo::default();
    let mut density = None;
    let mut seen = false;
    let (mut xmp_packet, mut iptc_packet) = (None, None);
    if source.starts_with(b"\xff\xd8") {
        let mut extensions = Vec::new();
        jpeg_segments(source, |marker, start, end| {
            let data = &source[start..end];
            if marker == 0xe1 && data.starts_with(b"Exif\0\0") {
                if seen {
                    return Err(INVALID);
                }
                seen = true;
                photo = Photo::parse(data, limit)?;
            } else if marker == 0xe1 && data.starts_with(XMP_JPEG) {
                packet(&mut xmp_packet, &data[XMP_JPEG.len()..], limit)?;
            } else if marker == 0xe1 && data.starts_with(b"http://ns.adobe.com/xmp/extension/\0") {
                if extensions.len() >= MAX_METADATA / std::mem::size_of::<&[u8]>() {
                    return Err(BUDGET);
                }
                extensions.push(&data[35..]);
            } else if marker == 0xed && data.starts_with(b"Photoshop 3.0\0") {
                if let Some(bytes) = iptc::photoshop(data, limit.min(MAX_EXIF))? {
                    packet(&mut iptc_packet, &bytes, limit)?;
                }
            } else if marker == 0xe0 && data.starts_with(b"JFIF\0") && data.len() >= 12 {
                let x = u16::from_be_bytes([data[8], data[9]]) as u32;
                let y = u16::from_be_bytes([data[10], data[11]]) as u32;
                if x > 0 && y > 0 && matches!(data[7], 1 | 2) {
                    density = Some((x, y, if data[7] == 1 { 2 } else { 3 }, 1));
                }
            }
            Ok(())
        })?;
        if let Some(bytes) = xmp_packet.take() {
            xmp_packet = Some(xmp::from_jpeg(
                &bytes,
                &extensions,
                limit.min(MAX_METADATA),
            )?);
        } else if !extensions.is_empty() {
            return Err(INVALID);
        }
    } else if source.starts_with(b"\x89PNG\r\n\x1a\n") {
        png_chunks(source, |kind, data, start, end| {
            if replaced_chunk(kind, data) {
                if png::crc32(&source[start + 4..end - 4])
                    != u32::from_be_bytes(source[end - 4..end].try_into().unwrap())
                {
                    return Err(INVALID);
                }
                if kind == b"eXIf" {
                    if seen {
                        return Err(INVALID);
                    }
                    seen = true;
                    photo = Photo::parse(data, limit)?;
                } else if kind == b"pHYs" && data.len() == 9 && data[8] == 1 {
                    let x = u32::from_be_bytes(data[..4].try_into().unwrap());
                    let y = u32::from_be_bytes(data[4..8].try_into().unwrap());
                    if x > 0 && y > 0 {
                        density = Some((x, y, 3, 100));
                    }
                } else if matches!(kind, b"iTXt" | b"tEXt" | b"zTXt")
                    && let Some((tag, bytes)) = text_chunk(kind, data, limit)?
                {
                    packet(
                        if tag == 700 {
                            &mut xmp_packet
                        } else {
                            &mut iptc_packet
                        },
                        &bytes,
                        limit,
                    )?;
                }
            }
            Ok(())
        })?;
    } else if source.starts_with(b"II*\0") || source.starts_with(b"MM\0*") {
        photo = Photo::parse(source, limit)?;
    } else if source.starts_with(b"RIFF") && source.get(8..12) == Some(b"WEBP") {
        let end = 8usize
            .checked_add(u32::from_le_bytes(source[4..8].try_into().unwrap()) as usize)
            .filter(|&n| n <= source.len())
            .ok_or(INVALID)?;
        let mut at = 12;
        while at < end {
            let header = source
                .get(at..at + 8)
                .filter(|_| at + 8 <= end)
                .ok_or(INVALID)?;
            let len = u32::from_le_bytes(header[4..].try_into().unwrap()) as usize;
            let next = at
                .checked_add(8)
                .and_then(|n| n.checked_add(len))
                .filter(|&n| n <= end)
                .ok_or(INVALID)?;
            if &header[..4] == b"EXIF" {
                if seen {
                    return Err(INVALID);
                }
                seen = true;
                photo = Photo::parse(&source[at + 8..next], limit)?;
            } else if &header[..4] == b"XMP " {
                packet(&mut xmp_packet, &source[at + 8..next], limit)?;
            }
            at = next
                .checked_add(len % 2)
                .filter(|&n| n <= end)
                .ok_or(INVALID)?;
        }
    }
    if let Some((x, y, unit, denominator)) = density {
        photo.density(x, y, unit, denominator);
    }
    for (tag, packet) in [(700, xmp_packet), (33723, iptc_packet)] {
        if let Some(value) = packet {
            if photo
                .primary
                .iter()
                .any(|f| f.tag == tag && f.value != value)
            {
                return Err(INVALID);
            }
            set(
                &mut photo.primary,
                tag,
                if tag == 700 { 1 } else { 7 },
                value,
            );
        }
    }
    let swap = number(&photo.primary, 274).is_some_and(|n| (5..=8).contains(&n));
    if swap {
        photo.swap_resolution();
    }
    for field in &mut photo.primary {
        if field.tag == 700 {
            field.value = xmp::rewrite(&field.value, None, true, swap)?;
        }
        if field.tag == 33723 {
            field.value = iptc::normalize(&field.value, None, limit.min(MAX_EXIF))?;
        }
    }
    if !photo.empty() {
        set(&mut photo.primary, 274, 3, 1u16.to_le_bytes().to_vec());
    }
    photo.encode(limit)
}
/// Attach camera metadata to a newly encoded PNG/JPEG/TIFF containing upright
/// sRGB pixels. GPS is explicit; source thumbnails and maker notes are discarded.
/// XMP and IPTC use each output container's standard metadata framing.
pub fn write<'a>(
    image: impl Into<std::borrow::Cow<'a, [u8]>>,
    metadata: &[u8],
    include_gps: bool,
    swap_axes: bool,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let image = image.into();
    if image.len() > limit {
        return Err(BUDGET);
    }
    if metadata.is_empty() {
        return Ok(image.into_owned());
    }
    let mut photo = Photo::parse(metadata, MAX_METADATA)?;
    let (width, height, mime) = if image.starts_with(b"\x89PNG\r\n\x1a\n") {
        let h = image
            .get(8..24)
            .filter(|b| &b[..8] == b"\0\0\0\rIHDR")
            .ok_or(INVALID)?;
        (
            u32::from_be_bytes(h[8..12].try_into().unwrap()),
            u32::from_be_bytes(h[12..16].try_into().unwrap()),
            "image/png",
        )
    } else if image.starts_with(b"\xff\xd8") {
        let h = image_header::jpeg(&image)?;
        (h.width, h.height, "image/jpeg")
    } else {
        let tiff = Tiff::new(&image)?;
        let mut remaining = MAX_EXIF;
        let fields = tiff.fields(
            tiff.u32(4)? as usize,
            |tag| matches!(tag, 256 | 257),
            &mut remaining,
        )?;
        (
            number(&fields, 256).ok_or(INVALID)?,
            number(&fields, 257).ok_or(INVALID)?,
            "image/tiff",
        )
    };
    if width == 0 || height == 0 {
        return Err(INVALID);
    }
    if swap_axes {
        photo.swap_resolution();
    }
    photo.normalized(width, height, include_gps);
    for field in &mut photo.primary {
        if field.tag == 700 {
            field.value = xmp::rewrite(
                &field.value,
                Some((width, height, mime)),
                include_gps,
                swap_axes,
            )?;
        }
        if field.tag == 33723 {
            field.value = iptc::normalize(&field.value, Some((width, height)), MAX_EXIF)?;
        }
    }
    // The complete normalized metadata must fit when it is read back, even
    // when JPEG/PNG store the packets outside EXIF in separate segments/chunks.
    let metadata_size = 14
        + if photo.camera.is_empty() { 0 } else { 18 }
        + if photo.gps.is_empty() { 0 } else { 18 }
        + photo
            .primary
            .iter()
            .chain(&photo.camera)
            .chain(&photo.gps)
            .map(|f| {
                12 + if f.value.len() > 4 {
                    (f.value.len() + 1) & !1
                } else {
                    0
                }
            })
            .sum::<usize>();
    if metadata_size > MAX_METADATA {
        return Err(BUDGET);
    }
    let resolution = photo.resolution();
    let mut xmp_packet = None;
    let mut iptc_packet = None;
    if image.starts_with(b"\x89PNG") || image.starts_with(b"\xff\xd8") {
        for tag in [700, 33723] {
            if let Some(at) = photo.primary.iter().position(|f| f.tag == tag) {
                let field = photo.primary.remove(at);
                if tag == 700 {
                    xmp_packet = Some(field.value);
                } else {
                    iptc_packet = Some(field.value);
                }
            }
        }
    }
    if image.starts_with(b"\x89PNG\r\n\x1a\n") {
        let exif = photo.encode(MAX_EXIF)?;
        let mut added = Vec::with_capacity(exif.len() + 33);
        png::chunk(&mut added, b"eXIf", &exif);
        if let Some(bytes) = xmp_packet {
            let mut data = b"XML:com.adobe.xmp\0\0\0\0\0".to_vec();
            data.extend(bytes);
            png::chunk(&mut added, b"iTXt", &data);
        }
        if let Some(bytes) = iptc_packet {
            use std::fmt::Write;
            let mut text = format!("Raw profile type iptc\0\niptc\n{:8}\n", bytes.len());
            for byte in bytes {
                write!(&mut text, "{byte:02x}").unwrap();
            }
            text.push('\n');
            png::chunk(&mut added, b"tEXt", text.as_bytes());
        }
        if let Some((x, y)) = resolution {
            let mut data = ((x / 0.0254).round().min(u32::MAX as f64) as u32)
                .to_be_bytes()
                .to_vec();
            data.extend(((y / 0.0254).round().min(u32::MAX as f64) as u32).to_be_bytes());
            data.push(1);
            png::chunk(&mut added, b"pHYs", &data);
        }
        // Validate the complete chunk sequence and budget before moving bytes.
        // Retained chunks are compacted first so replacement metadata needs only
        // its net growth, even when the supplied PNG already fills the limit.
        let mut length = 8usize;
        let mut inserted = false;
        let mut image_end = 8;
        png_chunks(&image, |kind, data, start, end| {
            let copied = if replaced_chunk(kind, data) {
                0
            } else {
                end - start
            };
            let extra = if kind == b"IHDR" { added.len() } else { 0 };
            length = length
                .checked_add(copied + extra)
                .filter(|&n| n <= limit)
                .ok_or(BUDGET)?;
            if kind == b"IHDR" {
                if inserted || data.len() != 13 {
                    return Err(INVALID);
                }
                inserted = true;
            }
            image_end = end;
            Ok(())
        })?;
        if !inserted {
            return Err(INVALID);
        }
        if let std::borrow::Cow::Borrowed(bytes) = image {
            let mut output = Vec::with_capacity(length);
            output.extend(&bytes[..33]);
            output.extend(&added);
            png_chunks(bytes, |kind, data, start, end| {
                if kind != b"IHDR" && !replaced_chunk(kind, data) {
                    output.extend(&bytes[start..end]);
                }
                Ok(())
            })?;
            return Ok(output);
        }
        let mut output = image.into_owned();
        let (mut read, mut written) = (8, 8);
        while read < image_end {
            let end =
                read + 12 + u32::from_be_bytes(output[read..read + 4].try_into().unwrap()) as usize;
            if !replaced_chunk(&output[read + 4..read + 8], &output[read + 8..end - 4]) {
                output.copy_within(read..end, written);
                written += end - read;
            }
            read = end;
        }
        output.truncate(written);
        output.reserve_exact(added.len());
        output.resize(length, 0);
        output.copy_within(33..written, 33 + added.len());
        output[33..33 + added.len()].copy_from_slice(&added);
        Ok(output)
    } else if image.starts_with(b"\xff\xd8") {
        let exif = photo.encode(MAX_EXIF)?;
        if exif.len() + 12 > limit {
            return Err(BUDGET);
        }
        let mut output = Vec::with_capacity(image.len().saturating_add(exif.len() + 10).min(limit));
        output.extend(b"\xff\xd8\xff\xe1");
        output.extend(((exif.len() + 8) as u16).to_be_bytes());
        output.extend(b"Exif\0\0");
        output.extend(exif);
        if let Some(bytes) = xmp_packet {
            xmp::write_jpeg(&mut output, &bytes, limit)?;
        }
        if let Some(bytes) = iptc_packet {
            let size = bytes.len() + bytes.len() % 2 + 28;
            if size > u16::MAX as usize || output.len() + size + 2 > limit {
                return Err(BUDGET);
            }
            output.extend(b"\xff\xed");
            output.extend((size as u16).to_be_bytes());
            output.extend(b"Photoshop 3.0\0");
            output.extend(b"8BIM\x04\x04\0\0");
            output.extend((bytes.len() as u32).to_be_bytes());
            output.extend(&bytes);
            if bytes.len() % 2 == 1 {
                output.push(0);
            }
        }
        let mut copied = 2;
        let end = jpeg_segments(&image, |marker, start, end| {
            let data = &image[start..end];
            if (marker == 0xe1
                && (data.starts_with(b"Exif\0\0")
                    || data.starts_with(XMP_JPEG)
                    || data.starts_with(b"http://ns.adobe.com/xmp/extension/\0")))
                || (marker == 0xed && data.starts_with(b"Photoshop 3.0\0"))
            {
                copied = end;
                return Ok(());
            }
            let output_start = output.len();
            if output
                .len()
                .checked_add(end - copied)
                .is_none_or(|n| n > limit)
            {
                return Err(BUDGET);
            }
            output.extend(&image[copied..end]);
            if marker == 0xe0
                && data.starts_with(b"JFIF\0")
                && data.len() >= 12
                && let Some((x, y)) = resolution.filter(|&(x, y)| x <= 65535. && y <= 65535.)
            {
                let offset = output_start + start - copied;
                output[offset + 7] = 1;
                output[offset + 8..offset + 10].copy_from_slice(&(x.round() as u16).to_be_bytes());
                output[offset + 10..offset + 12].copy_from_slice(&(y.round() as u16).to_be_bytes());
            }
            copied = end;
            Ok(())
        })?;
        if output
            .len()
            .checked_add(image.len() - copied.min(end))
            .is_none_or(|n| n > limit)
        {
            return Err(BUDGET);
        }
        output.extend(&image[copied.min(end)..]);
        Ok(output)
    } else {
        // Preserve encoded strips at their existing offsets. Append a replacement
        // IFD and metadata, then redirect the little-endian output's header.
        let tiff = Tiff::new(&image)?;
        let mut remaining = MAX_EXIF;
        if !tiff.little {
            return Err("Metadata writing requires little-endian TIFF output");
        }
        let fields = tiff.fields(
            tiff.u32(4)? as usize,
            |tag| !descriptive(tag) && !matches!(tag, 34665 | 34853),
            &mut remaining,
        )?;
        photo.primary.extend(fields);
        let mut output = image.into_owned();
        if !output.len().is_multiple_of(2) {
            output.reserve_exact(1);
            output.push(0);
        }
        let at = u32::try_from(output.len()).map_err(|_| BUDGET)?;
        photo.append(&mut output, limit)?;
        output[4..8].copy_from_slice(&at.to_le_bytes());
        Ok(output)
    }
}
