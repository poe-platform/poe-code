//! Validated spreadsheet image resources, using the shared native raster codecs.
use super::png_pixels::{Raster, still_format};
use std::sync::Arc;
fn pay(work: &mut usize, amount: usize) -> Result<(), String> {
    *work = work
        .checked_sub(amount)
        .ok_or("Drawing image exceeds its limit")?;
    Ok(())
}
/// Validated raster data, reusable across pictures without repeated decoding.
/// Browser/Excel image formats retain their bytes. Other native raster formats
/// and EXIF-oriented images are normalized to PNG for consistent display.
#[derive(Clone)]
pub struct DrawingImage {
    pub(in crate::commands) bytes: Arc<Vec<u8>>,
    pub(in crate::commands) kind: &'static str,
    pub(in crate::commands) extension: &'static str,
    size: [usize; 2],
}
impl DrawingImage {
    pub fn read(bytes: &[u8], work: &mut usize) -> Result<Self, String> {
        pay(work, bytes.len().saturating_mul(2).saturating_add(4096))?;
        let mut raster = Raster::decode(bytes, *work)?;
        pay(work, raster.pixels.len().saturating_mul(8))?;
        let format = still_format(bytes);
        let oriented = raster.orientation.is_some_and(|n| (2..=8).contains(&n));
        let convert = oriented || !matches!(format, Some("png" | "jpeg" | "gif" | "webp" | "bmp"));
        if oriented {
            raster.orient(raster.orientation.unwrap());
            raster.orientation = None;
        }
        let size = [raster.width, raster.height];
        let (extension, kind, data) = if convert {
            pay(
                work,
                raster.pixels.len().saturating_mul(8).saturating_add(4096),
            )?;
            ("png", "image/png", raster.png())
        } else {
            let (extension, kind) = match format {
                Some("jpeg") => ("jpeg", "image/jpeg"),
                Some("gif") => ("gif", "image/gif"),
                Some("webp") => ("webp", "image/webp"),
                Some("bmp") => ("bmp", "image/bmp"),
                _ => ("png", "image/png"),
            };
            (extension, kind, bytes.to_vec())
        };
        Ok(Self {
            bytes: Arc::new(data),
            kind,
            extension,
            size,
        })
    }
    pub fn size(&self) -> [usize; 2] {
        self.size
    }
    pub fn content_type(&self) -> &'static str {
        self.kind
    }
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}
