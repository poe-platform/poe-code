//! Shared Office and SVG PDF image resources.
use super::super::png_pixels::Raster;
pub(super) struct Image {
    pub(super) width: usize,
    pub(super) height: usize,
    channels: usize,
    jpeg: bool,
    pub(super) bytes: Vec<u8>,
    pub(super) alpha: Vec<u8>,
}
impl Image {
    pub(super) fn objects(self, number: usize, interpolate: bool) -> (Vec<u8>, Option<Vec<u8>>) {
        let interpolation = if interpolate {
            "/Interpolate true\n"
        } else {
            ""
        };
        let common = format!(
            "/Type /XObject\n/Subtype /Image\n{interpolation}/Width {}\n/Height {}\n/BitsPerComponent 8\n",
            self.width, self.height
        );
        let color = match self.channels {
            1 => "DeviceGray",
            4 => "DeviceCMYK",
            _ => "DeviceRGB",
        };
        let filter = if self.jpeg {
            "/Filter /DCTDecode\n"
        } else {
            "/Filter /FlateDecode\n"
        };
        let mask = if self.alpha.is_empty() {
            String::new()
        } else {
            format!("/SMask {} 0 R\n", number + 1)
        };
        let body = stream(
            &format!("{common}/ColorSpace /{color}\n{filter}{mask}"),
            &if self.jpeg {
                self.bytes
            } else {
                crate::commands::codecs::zlib_compress(&self.bytes)
            },
        );
        let alpha = if !self.alpha.is_empty() {
            Some(stream(
                &(common + "/ColorSpace /DeviceGray\n/Filter /FlateDecode\n"),
                &crate::commands::codecs::zlib_compress(&self.alpha),
            ))
        } else {
            None
        };
        (body, alpha)
    }

    pub(super) fn from_raster(image: Raster) -> Self {
        let alpha = if image.pixels.iter().any(|p| p[3] != 255) {
            image.pixels.iter().map(|p| p[3]).collect()
        } else {
            Vec::new()
        };
        Self {
            width: image.width,
            height: image.height,
            channels: 3,
            jpeg: false,
            bytes: image
                .pixels
                .iter()
                .flat_map(|p| p[..3].iter().copied())
                .collect(),
            alpha,
        }
    }

    pub(super) fn read(bytes: &[u8], limit: usize) -> Result<Option<Self>, ()> {
        if bytes.starts_with(b"\x89PNG") {
            let image = match Raster::decode(bytes, limit) {
                Ok(image) => image,
                Err("image exceeds memory budget") => return Err(()),
                Err(_) => return Ok(None),
            };
            Ok(Some(Self::from_raster(image)))
        } else if bytes.len() > 3 && bytes.starts_with(b"\xff\xd8") {
            let mut image = Self {
                width: 1,
                height: 1,
                channels: 3,
                jpeg: true,
                bytes: bytes.to_vec(),
                alpha: Vec::new(),
            };
            let mut pos = 2;
            while pos + 1 < bytes.len() {
                if bytes[pos] != 255 {
                    pos += 1;
                    continue;
                }
                while bytes.get(pos) == Some(&255) {
                    pos += 1;
                }
                let Some(&marker) = bytes.get(pos) else { break };
                pos += 1;
                if matches!(marker, 217 | 218) {
                    break;
                }
                if matches!(marker, 1 | 208..=216) {
                    continue;
                }
                let Some(length) = bytes.get(pos..pos + 2) else {
                    break;
                };
                let length = usize::from(u16::from_be_bytes(length.try_into().unwrap()));
                if length < 2 || pos + length > bytes.len() {
                    break;
                }
                if matches!(marker, 192..=194) && length >= 8 {
                    image.height =
                        usize::from(u16::from_be_bytes([bytes[pos + 3], bytes[pos + 4]])).max(1);
                    image.width =
                        usize::from(u16::from_be_bytes([bytes[pos + 5], bytes[pos + 6]])).max(1);
                    image.channels = usize::from(bytes[pos + 7]);
                    break;
                }
                pos += length;
            }
            Ok(Some(image))
        } else {
            Ok(None)
        }
    }
}

pub(super) fn stream(dict: &str, bytes: &[u8]) -> Vec<u8> {
    let mut out = format!("<<\n{dict}/Length {}\n>>\nstream\n", bytes.len()).into_bytes();
    out.extend_from_slice(bytes);
    out.extend_from_slice(b"\nendstream");
    out
}
