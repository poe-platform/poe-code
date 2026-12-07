fn predictor(row: &[u8], previous: &[u8], stride: usize, index: usize, filter: u8) -> u8 {
    match filter {
        0 => 0,
        1 => index.checked_sub(stride).map_or(0, |left| row[left]),
        2 => previous.get(index).copied().unwrap_or(0),
        3 | 4 => {
            let left = index.checked_sub(stride).map_or(0, |i| row[i]);
            let up = previous.get(index).copied().unwrap_or(0);
            if filter == 3 {
                return ((u16::from(left) + u16::from(up)) / 2) as u8;
            }
            let upper_left = index
                .checked_sub(stride)
                .and_then(|i| previous.get(i))
                .copied()
                .unwrap_or(0);
            let prediction = i32::from(left) + i32::from(up) - i32::from(upper_left);
            [left, up, upper_left]
                .into_iter()
                .min_by_key(|value| (prediction - i32::from(*value)).abs())
                .unwrap()
        }
        _ => unreachable!("validated PNG filter"),
    }
}

/// Reconstruct a PNG row suffix in place. Bytes before `start` are already decoded.
pub fn unfilter(
    row: &mut [u8],
    previous: &[u8],
    stride: usize,
    filter: u8,
    start: usize,
) -> Result<(), &'static str> {
    if start == row.len() || filter == 0 {
        return Ok(());
    }
    if filter > 4 {
        return Err("Invalid PNG filter");
    }
    for index in start..row.len() {
        row[index] = row[index].wrapping_add(predictor(row, previous, stride, index, filter));
    }
    Ok(())
}

/// Filter a PNG row suffix backward, preserving its original preceding bytes.
pub fn filter(
    row: &mut [u8],
    previous: &[u8],
    stride: usize,
    filter: u8,
    start: usize,
) -> Result<(), &'static str> {
    if start == row.len() || filter == 0 {
        return Ok(());
    }
    if filter > 4 {
        return Err("Invalid PNG filter");
    }
    for index in (start..row.len()).rev() {
        row[index] = row[index].wrapping_sub(predictor(row, previous, stride, index, filter));
    }
    Ok(())
}

/// Sum absolute signed residuals for each PNG filter over an unfiltered suffix.
pub fn scores(row: &[u8], previous: &[u8], stride: usize, start: usize) -> [u64; 5] {
    let mut scores = [0; 5];
    for (filter, score) in scores.iter_mut().enumerate() {
        for index in start..row.len() {
            let residual =
                row[index].wrapping_sub(predictor(row, previous, stride, index, filter as u8));
            *score += u64::from(residual.min(residual.wrapping_neg()));
        }
    }
    scores
}
