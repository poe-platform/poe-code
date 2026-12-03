/*
 * This file is part of the LibreOffice project.
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 *
 * This file incorporates work covered by the following license notice:
 *
 *   Licensed to the Apache Software Foundation (ASF) under one or more
 *   contributor license agreements. See the NOTICE file distributed
 *   with this work for additional information regarding copyright
 *   ownership. The ASF licenses this file to you under the Apache
 *   License, Version 2.0 (the "License"); you may not use this file
 *   except in compliance with the License. You may obtain a copy of
 *   the License at http://www.apache.org/licenses/LICENSE-2.0 .
 */
//! Linear chart scale selection adapted from LibreOffice ScaleAutomatism.cxx
//! and VCartesianAxis::estimateMaximumAutoMainIncrementCount (MPL-2.0).
use super::*;

fn linear(mut bounds: [f64; 2], mut fixed: [bool; 2], unit: Option<f64>, count: usize,
    percent: bool, work: &mut usize) -> Result<(f64, f64, f64), String> {
    if fixed[0] && fixed[1] && bounds[0] >= bounds[1] { return Err("Invalid chart axis bounds".into()); }
    if bounds[0] > bounds[1] {
        if !fixed[1] { bounds[1] = bounds[0]; } else { bounds[0] = bounds[1]; }
    }
    let negative = bounds[0] < 0. && bounds[1] <= 0.;
    if negative { bounds = [-bounds[1], -bounds[0]]; fixed.swap(0, 1); }
    let [source_low, source_high] = bounds;
    if !fixed[0] && bounds[0] > 0. {
        if bounds[0] == bounds[1] || bounds[0] / bounds[1] < 5. / 6. { bounds[0] = 0.; }
        else { bounds[0] -= (bounds[1] - bounds[0]) / 2.; }
    }
    if bounds[0] == bounds[1] {
        if !fixed[1] { bounds[1] = if bounds[1] == 0. { 1. } else { bounds[1] * 2. }; }
        else { bounds[0] = if bounds[0] == 0. { -1. } else { bounds[0] / 2. }; }
    }
    let range = bounds[1] - bounds[0];
    if !range.is_finite() || range <= 0. { return Err("Invalid chart axis bounds".into()); }
    let base = if fixed[0] { bounds[0] } else if fixed[1] { bounds[1] } else { 0. };
    let raw = range / count as f64;
    let mut magnitude = 10_f64.powf(raw.log10().floor());
    let ratio = raw / magnitude;
    let mut normalized = if ratio <= 1. { 1. } else if ratio <= 2. { 2. } else if ratio <= 5. { 5. } else { magnitude *= 10.; 1. };
    // Arithmetic at an exact decimal boundary can differ by a few ULPs.
    let rounded = |v: f64, up: bool| {
        let nearest = v.round();
        if (v - nearest).abs() <= 4. * f64::EPSILON * v.abs().max(1.) { nearest }
        else if up { v.ceil() } else { v.floor() }
    };
    loop {
        pay(work, 64)?;
        let step = unit.unwrap_or(normalized * magnitude);
        if !step.is_finite() || step <= 0. { return Err("Invalid chart axis bounds".into()); }
        let [mut low, mut high] = bounds;
        if !fixed[0] {
            low = base + rounded((low - base) / step, false) * step;
            if !percent && low != 0. && (high - source_low) / (high - low) > 20. / 21. { low -= step; }
        }
        if !fixed[1] {
            high = base + rounded((high - base) / step, true) * step;
            if !percent && high != 0. && (source_high - low) / (high - low) > 20. / 21. { high += step; }
        }
        if !low.is_finite() || !high.is_finite() || low >= high { return Err("Invalid chart axis bounds".into()); }
        if unit.is_some() || rounded((high - low) / step, false) <= count as f64 {
            let (low, high) = if negative { (-high, -low) } else { (low, high) };
            return Ok((if low == 0. { 0. } else { low }, if high == 0. { 0. } else { high }, step));
        }
        if normalized == 1. { normalized = 2.; }
        else if normalized == 2. { normalized = 5.; }
        else { normalized = 1.; magnitude *= 10.; }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn ticks(data: [f64; 2], node: Option<&Element>, length: f64, horizontal: bool,
    style: &(f64, String, &'static terminal_png_rust::font::Font<'static>),
    percent: bool, date1904: bool, work: &mut usize) -> Result<(f64, f64, f64), String> {
    let scaling = node.and_then(|n| child(n, "scaling"));
    let minimum = scaling.and_then(|s| number(s, "min"));
    let maximum = scaling.and_then(|s| number(s, "max"));
    let unit = node.and_then(|n| number(n, "majorUnit")).filter(|n| *n > 0.);
    let data = data.map(|v| if v.is_finite() { v } else { 0. });
    if scaling.and_then(|s| number(s, "logBase")).is_some() {
        let [a, b, step, _] = chart::automatic_linear_bounds(data[0].min(0.), data[1].max(0.));
        return Ok((minimum.unwrap_or(a), maximum.unwrap_or(b), unit.unwrap_or(step)));
    }
    let bounds = [minimum.unwrap_or(if percent { if data[0] < 0. { -1. } else { 0. } } else { data[0] }),
        maximum.unwrap_or(if percent { if data[1] > 0. { 1. } else { 0. } } else { data[1] })];
    let (size, _, font) = style;
    let height = f64::from(font.ascent() - font.descent()) * size / f64::from(font.units_per_em());
    let mut count = if horizontal { 10 } else { (length / (height + 4.)) as usize }.clamp(2, 10);
    let format = node.and_then(|n| child(n, "numFmt")).and_then(|n| attribute(n, "formatCode"));
    loop {
        let result = linear(bounds, [minimum.is_some(), maximum.is_some()], unit, count, percent, work)?;
        if !horizontal || unit.is_some() { return Ok(result); }
        let (low, high, step) = result;
        let mut width = 0_f64;
        for i in 0..=count {
            let v = low + i as f64 * step;
            if v > high + step * 0.00001 { break; }
            let text = if let Some(format) = format { labels::formatted(v, format, date1904, work)? } else { tick(v, percent) };
            pay(work, text.len().saturating_mul(16))?;
            width = width.max(shape::text::width(&text, *size, font));
        }
        let fitting = ((length / (width + 4.)) as usize).clamp(2, 10);
        if fitting >= count { return Ok(result); }
        count = fitting;
    }
}
