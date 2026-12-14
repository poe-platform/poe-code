//! Bounded horizontal predefined Unicode CMaps, independent of raster fonts.
#[derive(Clone, Copy)]
pub(super) struct CMap {
    ranges: &'static [[u8; 10]],
    utf16: bool,
}

impl CMap {
    pub(super) fn named(name: &[u8]) -> Option<Self> {
        let bytes: &[u8] = match name {
            b"/UniKS-UTF16-H" => include_bytes!("pdf_cmaps/UniKS-UTF16-H.cmap"),
            b"/UniKS-UCS2-H" => include_bytes!("pdf_cmaps/UniKS-UCS2-H.cmap"),
            b"/UniCNS-UTF16-H" => include_bytes!("pdf_cmaps/UniCNS-UTF16-H.cmap"),
            b"/UniGB-UTF16-H" => include_bytes!("pdf_cmaps/UniGB-UTF16-H.cmap"),
            _ => return None,
        };
        Some(Self {
            ranges: bytes.as_chunks::<10>().0,
            utf16: name != b"/UniKS-UCS2-H",
        })
    }

    // Return the source code for ToUnicode, the CID for widths, and its label.
    pub(super) fn next(&self, bytes: &mut &[u8]) -> Option<(u32, u16, char)> {
        let first = u16::from_be_bytes(bytes.get(..2)?.try_into().ok()?);
        *bytes = &bytes[2..];
        let (code, scalar) = if self.utf16 && (0xd800..=0xdbff).contains(&first) {
            let second = u16::from_be_bytes(bytes.get(..2)?.try_into().ok()?);
            if !(0xdc00..=0xdfff).contains(&second) {
                return None;
            }
            *bytes = &bytes[2..];
            (
                (u32::from(first) << 16) | u32::from(second),
                0x10000 + ((u32::from(first) - 0xd800) << 10) + u32::from(second) - 0xdc00,
            )
        } else {
            (u32::from(first), u32::from(first))
        };
        let label = char::from_u32(scalar)?;
        let index = self
            .ranges
            .partition_point(|row| u32::from_be_bytes(row[..4].try_into().unwrap()) <= code);
        let row = self.ranges.get(index.checked_sub(1)?)?;
        let first = u32::from_be_bytes(row[..4].try_into().ok()?);
        let last = u32::from_be_bytes(row[4..8].try_into().ok()?);
        if code > last {
            return None;
        }
        let cid = u32::from(u16::from_be_bytes([row[8], row[9]])) + code - first;
        Some((code, u16::try_from(cid).ok()?, label))
    }
}
