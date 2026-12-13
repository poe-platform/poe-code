//! PNG virtual canvas dimensions and signed pixel offsets, independent of the raster.
#[derive(Clone, Copy, Default)]
pub(super) struct Page {
    pub width: u32,
    pub height: u32,
    pub x: i64,
    pub y: i64,
}

impl Page {
    pub fn read(bytes: &[u8]) -> Self {
        let mut page = Self::default();
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            return page;
        }
        let mut at: usize = 8;
        while let Some(header) = bytes.get(at..at + 8) {
            let len = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
            let Some(end) = at
                .checked_add(12)
                .and_then(|n| n.checked_add(len))
                .filter(|&n| n <= bytes.len())
            else {
                break;
            };
            let kind = &header[4..];
            let data = &bytes[at + 8..end - 4];
            if len == 9 && data[8] == 0 && matches!(kind, b"vpAg" | b"oFFs") {
                let crc = u32::from_be_bytes(bytes[end - 4..end].try_into().unwrap());
                if terminal_png_rust::png::crc32(&bytes[at + 4..end - 4]) == crc {
                    if kind == b"vpAg" {
                        page.width = u32::from_be_bytes(data[..4].try_into().unwrap());
                        page.height = u32::from_be_bytes(data[4..8].try_into().unwrap());
                    } else {
                        page.x = i32::from_be_bytes(data[..4].try_into().unwrap()).into();
                        page.y = i32::from_be_bytes(data[4..8].try_into().unwrap()).into();
                    }
                }
            }
            at = end;
            if kind == b"IEND" {
                break;
            }
        }
        page
    }

    pub fn write(self, bytes: &mut Vec<u8>) {
        let mut chunks = Vec::new();
        for (kind, a, b, present) in [
            (
                b"vpAg",
                self.width,
                self.height,
                self.width != 0 || self.height != 0,
            ),
            (
                b"oFFs",
                self.x as u32,
                self.y as u32,
                self.x != 0 || self.y != 0,
            ),
        ] {
            if !present {
                continue;
            }
            chunks.extend(9u32.to_be_bytes());
            let start = chunks.len();
            chunks.extend(kind);
            chunks.extend(a.to_be_bytes());
            chunks.extend(b.to_be_bytes());
            chunks.push(0);
            chunks.extend(terminal_png_rust::png::crc32(&chunks[start..]).to_be_bytes());
        }
        bytes.splice(33..33, chunks);
    }
}
