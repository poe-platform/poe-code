/// Reconstruct a PNG row suffix in place. Bytes before `start` are already decoded.
pub fn unfilter(
    row: &mut [u8],
    previous: &[u8],
    stride: usize,
    filter: u8,
    start: usize,
) -> Result<(), &'static str> {
    if start == row.len() {
        return Ok(());
    }
    match filter {
        0 => {}
        1 => {
            for i in start.max(stride)..row.len() {
                row[i] = row[i].wrapping_add(row[i - stride]);
            }
        }
        2 => {
            for (byte, &up) in row[start..]
                .iter_mut()
                .zip(previous.get(start..).unwrap_or_default())
            {
                *byte = byte.wrapping_add(up);
            }
        }
        3 => {
            for i in start..row.len() {
                let left = i.checked_sub(stride).map_or(0, |j| row[j]);
                let up = previous.get(i).copied().unwrap_or(0);
                row[i] = row[i].wrapping_add(((u16::from(left) + u16::from(up)) / 2) as u8);
            }
        }
        4 => {
            for i in start..row.len() {
                let left = i.checked_sub(stride).map_or(0, |j| row[j]);
                let up = previous.get(i).copied().unwrap_or(0);
                let ul = i
                    .checked_sub(stride)
                    .and_then(|j| previous.get(j))
                    .copied()
                    .unwrap_or(0);
                let p = i32::from(left) + i32::from(up) - i32::from(ul);
                let pred = [left, up, ul]
                    .into_iter()
                    .min_by_key(|c| (p - i32::from(*c)).abs())
                    .unwrap();
                row[i] = row[i].wrapping_add(pred);
            }
        }
        _ => return Err("Invalid PNG filter"),
    }
    Ok(())
}
