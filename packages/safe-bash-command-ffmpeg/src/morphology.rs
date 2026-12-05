#[derive(Clone, Copy)]
pub enum Operation {
    Deflate,
    Inflate,
    Erosion,
    Dilation,
}

#[derive(Clone, Copy)]
pub enum Format {
    Gray8,
    Rgba8,
    RgbaToGray8,
    Gray16Le,
    Gray16Be,
}

impl Format {
    fn strides(self) -> (usize, usize) {
        match self {
            Self::Gray8 => (1, 1),
            Self::Rgba8 => (4, 4),
            Self::RgbaToGray8 => (4, 1),
            Self::Gray16Le | Self::Gray16Be => (2, 2),
        }
    }
}

/// Filter a horizontal tile from three rows, including a one-pixel halo where
/// available. Callers repeat missing top/bottom rows. Horizontal edges reflect.
pub fn filter(
    rows: [&[u8]; 3],
    output: &mut [u8],
    start: usize,
    format: Format,
    operation: Operation,
    threshold: u16,
    coordinates: u8,
) {
    let (stride, output_stride) = format.strides();
    let width = rows[0].len() / stride;
    assert!(width > 0 && rows[0].len().is_multiple_of(stride));
    assert!(rows.iter().all(|row| row.len() == rows[0].len()));
    assert!(output.len().is_multiple_of(output_stride));
    let count = output.len() / output_stride;
    assert!(start <= width && count <= width - start);
    let read = |row: usize, x: usize| -> u16 {
        let offset = x * stride;
        match format {
            Format::Gray16Le => u16::from_le_bytes([rows[row][offset], rows[row][offset + 1]]),
            Format::Gray16Be => u16::from_be_bytes([rows[row][offset], rows[row][offset + 1]]),
            _ => rows[row][offset].into(),
        }
    };
    for (index, pixel) in output.chunks_exact_mut(output_stride).enumerate() {
        let x = start + index;
        let left = if x == 0 { 1.min(width - 1) } else { x - 1 };
        let right = if x + 1 == width {
            width.saturating_sub(2)
        } else {
            x + 1
        };
        let neighbors = [
            (0, left),
            (0, x),
            (0, right),
            (1, left),
            (1, right),
            (2, left),
            (2, x),
            (2, right),
        ];
        let center = read(1, x);
        let value = match operation {
            Operation::Deflate | Operation::Inflate => {
                let average = (neighbors
                    .iter()
                    .map(|&(row, x)| u32::from(read(row, x)))
                    .sum::<u32>()
                    / 8) as u16;
                match operation {
                    Operation::Deflate => center.min(average.max(center.saturating_sub(threshold))),
                    _ => center.max(average.min(center.saturating_add(threshold))),
                }
            }
            Operation::Erosion | Operation::Dilation => {
                let mut value = center;
                for (bit, &(row, x)) in neighbors.iter().enumerate() {
                    if coordinates & (1 << bit) != 0 {
                        value = match operation {
                            Operation::Erosion => value.min(read(row, x)),
                            _ => value.max(read(row, x)),
                        };
                    }
                }
                match operation {
                    Operation::Erosion => value.max(center.saturating_sub(threshold)),
                    _ => value.min(center.saturating_add(threshold)),
                }
            }
        };
        match format {
            Format::Gray16Le => pixel.copy_from_slice(&value.to_le_bytes()),
            Format::Gray16Be => pixel.copy_from_slice(&value.to_be_bytes()),
            Format::Rgba8 => pixel.copy_from_slice(&[
                value as u8,
                value as u8,
                value as u8,
                rows[1][x * stride + 3],
            ]),
            _ => pixel[0] = value as u8,
        }
    }
}

#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
#[path = "morphology-wasm.rs"]
mod wasm;
