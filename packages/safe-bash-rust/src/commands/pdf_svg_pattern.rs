//! SVG patterns reuse bounded vector tiles instead of allocating tiled bitmaps.
//! Coordinate rules follow resvg/usvg paint_server.rs at
//! e627252fd9378872e71ec69b0dd1511d2200e744 (MIT; tests/fixtures/LICENSE.resvg).
use super::*;

pub(super) struct Pattern<'a> {
    pub source: &'a SvgEl,
    pub content: &'a SvgEl,
    pub transform: Vec<String>,
    pub content_transform: Vec<String>,
    pub viewport: [f64; 2],
    pub tile: [f64; 4],
    pub columns: std::ops::Range<i64>,
    pub rows: std::ops::Range<i64>,
}
impl<'a> Pattern<'a> {
    pub(super) fn read(
        source: &'a SvgEl,
        definitions: &BTreeMap<String, &'a SvgEl>,
        viewport: [f64; 2],
        object: [f64; 4],
        region: [f64; 4],
        work: &mut usize,
    ) -> Result<Option<Self>, String> {
        let mut node = source;
        let mut attrs = BTreeMap::new();
        let mut content = None;
        let mut seen = Vec::new();
        loop {
            *work = work.checked_sub(256).ok_or("SVG patterns exceed limit")?;
            let pointer = node as *const SvgEl;
            if seen.contains(&pointer) {
                return Err("Cyclic SVG pattern reference".into());
            }
            if seen.len() >= 32 {
                return Err("SVG pattern reference nesting exceeds limit".into());
            }
            seen.push(pointer);
            let own = attributes(node);
            for key in [
                "x",
                "y",
                "width",
                "height",
                "patternUnits",
                "patternContentUnits",
                "patternTransform",
                "viewBox",
                "preserveAspectRatio",
            ] {
                if let Some(value) = own.get(key) {
                    attrs.entry(key.to_owned()).or_insert_with(|| value.clone());
                }
            }
            if content.is_none() && node.children.iter().any(|c| matches!(c, SvgChild::El(_))) {
                content = Some(node);
            }
            let Some(href) = own.get("href") else {
                break;
            };
            let id = href
                .strip_prefix('#')
                .ok_or("Expected local SVG pattern href")?;
            node = definitions
                .get(id)
                .ok_or("Missing SVG pattern definition")?;
            if node.name.rsplit(':').next() != Some("pattern") {
                return Err("Expected SVG pattern definition".into());
            }
        }
        let Some(content) = content else {
            return Ok(None);
        };
        let object_units = match attrs.get("patternUnits").map(String::as_str) {
            None | Some("objectBoundingBox") => true,
            Some("userSpaceOnUse") => false,
            _ => return Err("Unsupported SVG patternUnits".into()),
        };
        let content_units = match attrs.get("patternContentUnits").map(String::as_str) {
            None | Some("userSpaceOnUse") => false,
            Some("objectBoundingBox") => true,
            _ => return Err("Unsupported SVG patternContentUnits".into()),
        };
        let size = [object[2] - object[0], object[3] - object[1]];
        if (object_units || (content_units && !attrs.contains_key("viewBox")))
            && size.iter().any(|v| *v <= 0.)
        {
            return Ok(None);
        }
        let mut tile = [0.; 4];
        for (index, key) in ["x", "y", "width", "height"].into_iter().enumerate() {
            let axis = index % 2;
            tile[index] = if object_units {
                length(attrs.get(key), 0., 1.)? * size[axis]
                    + if index < 2 { object[axis] } else { 0. }
            } else {
                length(attrs.get(key), 0., viewport[axis])?
            };
        }
        if tile.iter().any(|v| !v.is_finite()) || tile[2] < 0. || tile[3] < 0. {
            return Err("Invalid SVG pattern size".into());
        }
        if tile[2] == 0. || tile[3] == 0. {
            return Ok(None);
        }
        let mut transform = Vec::new();
        if let Some(value) = attrs
            .get("patternTransform")
            .filter(|v| !v.trim().is_empty() && v.trim() != "none")
        {
            transforms(value, &mut transform)?;
        }
        let Some(visible) = opacity::clip(&transform, region)? else {
            return Ok(None);
        };
        let range = |axis: usize| -> Result<std::ops::Range<i64>, String> {
            let first = ((visible[axis] - tile[axis]) / tile[axis + 2]).floor();
            let end = ((visible[axis + 2] - tile[axis]) / tile[axis + 2]).ceil();
            if !first.is_finite()
                || !end.is_finite()
                || first.abs() >= i64::MAX as f64
                || end.abs() >= i64::MAX as f64
            {
                return Err("SVG pattern tile range exceeds limit".into());
            }
            Ok(first as i64..end as i64)
        };
        let columns = range(0)?;
        let rows = range(1)?;
        let count = (columns.end as i128 - columns.start as i128)
            .checked_mul(rows.end as i128 - rows.start as i128)
            .ok_or("SVG pattern tiles exceed limit")?;
        let cost = usize::try_from(count)
            .ok()
            .and_then(|n| n.checked_mul(256))
            .ok_or("SVG pattern tiles exceed limit")?;
        *work = work
            .checked_sub(cost)
            .ok_or("SVG pattern tiles exceed limit")?;
        let mut content_transform = Vec::new();
        let viewbox = attrs.get("viewBox").map(|v| svg_numbers(v)).transpose()?;
        let viewport = if viewbox.is_some() {
            if viewbox
                .as_ref()
                .is_some_and(|v| v.len() == 4 && (v[2] == 0. || v[3] == 0.))
            {
                return Ok(None);
            }
            view_box_transform(
                viewbox.as_deref(),
                &attrs,
                [tile[2], tile[3]],
                &mut content_transform,
            )?
        } else if content_units {
            // Pattern contents start at the tile origin, even when the object
            // and the tile have nonzero x/y. Only dimensions are scaled.
            content_transform.push(op(&[size[0], 0., 0., size[1], 0., 0.], "cm"));
            [1., 1.]
        } else {
            viewport
        };
        Ok(Some(Self {
            source,
            content,
            transform,
            content_transform,
            viewport,
            tile,
            columns,
            rows,
        }))
    }
}
