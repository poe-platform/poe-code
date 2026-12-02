//! Header/footer VML uses LH/CH/RH and LF/CF/RF picture slots. Preserve the
//! package graph; render only parsed geometry and embedded raster bytes.
//! Geometry regressions use XlsxWriter's Excel-authored header_image fixtures
//! (BSD-2-Clause, LICENSE.XlsxWriter), including its DPI-adjusted point sizes.
use super::*;
const VML: &str = "urn:schemas-microsoft-com:vml";
const OFFICE: &str = "urn:schemas-microsoft-com:office:office";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

pub struct PrintHeaderImage {
    /// Authored physical width and height in points.
    pub size: [f64; 2],
    pub svg: String,
}
fn pay(work: &mut usize, amount: usize) -> Result<(), String> {
    *work = work
        .checked_sub(amount)
        .ok_or("Header/footer image exceeds its limit")?;
    Ok(())
}
fn scalar(source: &str) -> Result<f64, String> {
    let source = source.trim();
    let (number, scale) = if let Some(s) = source.strip_suffix('f') {
        (s, 1. / 65536.)
    } else if let Some(s) = source.strip_suffix('%') {
        (s, 0.01)
    } else {
        (source, 1.)
    };
    let value = number
        .parse::<f64>()
        .map_err(|_| "Invalid header/footer image number")?
        * scale;
    if !value.is_finite() {
        return Err("Invalid header/footer image number".into());
    }
    Ok(value)
}
fn points(source: &str) -> Result<f64, String> {
    let source = source.trim();
    for (unit, scale) in [
        ("pt", 1.),
        ("px", 0.75),
        ("in", 72.),
        ("cm", 72. / 2.54),
        ("mm", 72. / 25.4),
        ("pc", 12.),
    ] {
        if let Some(value) = source.strip_suffix(unit) {
            return Ok(value
                .parse::<f64>()
                .map_err(|_| "Invalid header/footer image dimension")?
                * scale);
        }
    }
    if source == "0" {
        Ok(0.)
    } else {
        Err("Unsupported header/footer image unit".into())
    }
}
impl Drawing {
    /// Render a single Excel header/footer picture without fetching external
    /// content or changing the original VML/media parts. SVG is generated here;
    /// authored XML is never inserted into the rendered document.
    pub fn render_header_image(
        &self,
        id: &str,
        mut limit: usize,
    ) -> Result<PrintHeaderImage, String> {
        if !matches!(id, "LH" | "CH" | "RH" | "LF" | "CF" | "RF") || !self.is_vml() {
            return Err("Invalid header/footer image slot".into());
        }
        let (_, bytes) = self
            .parts
            .get(&self.root)
            .ok_or("Missing header/footer image drawing")?;
        pay(&mut limit, bytes.len().saturating_mul(64))?;
        let document = root(bytes)?;
        let shapes = children(&document)
            .filter(|e| {
                e.namespace == VML
                    && e.tag.rsplit(':').next() == Some("shape")
                    && attr(e, "id").is_some_and(|v| v.eq_ignore_ascii_case(id))
            })
            .collect::<Vec<_>>();
        let [shape] = shapes.as_slice() else {
            return Err("Missing or duplicate header/footer image slot".into());
        };
        let style: BTreeMap<_, _> = attr(shape, "style")
            .unwrap_or("")
            .split(';')
            .filter_map(|p| p.split_once(':'))
            .map(|(k, v)| (k.trim(), v.trim()))
            .collect();
        let dimension = |key| {
            points(
                style
                    .get(key)
                    .ok_or("Missing header/footer image dimensions")?,
            )
        };
        let [width, height] = [dimension("width")?, dimension("height")?];
        if [width, height]
            .iter()
            .any(|n| !n.is_finite() || *n <= 0. || *n > 1_000_000.)
        {
            return Err("Invalid header/footer image dimensions".into());
        }
        for name in ["margin-left", "margin-top"] {
            if style
                .get(name)
                .is_some_and(|s| points(s).map_or(true, |n| n != 0.))
            {
                return Err("Offset header/footer images are not supported yet".into());
            }
        }
        if style
            .get("rotation")
            .is_some_and(|s| scalar(s).map_or(true, |n| n % 360. != 0.))
        {
            return Err("Rotated header/footer images are not supported yet".into());
        }
        let data = children(shape)
            .find(|e| e.namespace == VML && e.tag.rsplit(':').next() == Some("imagedata"))
            .ok_or("Missing header/footer image data")?;
        let id = data
            .attrs
            .iter()
            .find_map(|(key, value)| {
                let (prefix, local) = key.split_once(':')?;
                let binding = format!("xmlns:{prefix}");
                let namespace = [data, *shape, &document]
                    .into_iter()
                    .find_map(|e| attr(e, &binding));
                ((local == "relid" && namespace == Some(OFFICE))
                    || (local == "id" && namespace == Some(REL)))
                .then_some(value.as_str())
            })
            .ok_or("Missing header/footer image relationship")?;
        let (_, rels) = self
            .parts
            .get(&rel_path(&self.root))
            .ok_or("Missing header/footer image relationships")?;
        pay(&mut limit, rels.len().saturating_mul(64))?;
        let relations = xml::parse(&office_xml::decode(rels)?, None, None)?.nodes;
        let (kind, bytes) = self.related(&relations, id, "image")?;
        if !matches!(
            kind,
            "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp"
        ) {
            return Err("Unsupported header/footer image format".into());
        }
        pay(
            &mut limit,
            bytes.len().saturating_mul(4).saturating_add(4096),
        )?;
        for (key, default) in [("gain", 1.), ("blacklevel", 0.), ("gamma", 1.)] {
            if attr(data, key).is_some_and(|s| scalar(s).map_or(true, |n| n != default)) {
                return Err("Header/footer image color adjustments are not supported yet".into());
            }
        }
        if ["bilevel", "grayscale"]
            .iter()
            .any(|key| attr(data, key).is_some_and(|v| !matches!(v, "f" | "false" | "0")))
            || attr(data, "chromakey").is_some()
        {
            return Err("Header/footer image color adjustments are not supported yet".into());
        }
        let crop = |key| attr(data, key).map_or(Ok(0.), scalar);
        let [left, top, right, bottom] = [
            crop("cropleft")?,
            crop("croptop")?,
            crop("cropright")?,
            crop("cropbottom")?,
        ];
        let iw = width / (1. - left - right);
        let ih = height / (1. - top - bottom);
        if [iw, ih]
            .iter()
            .any(|n| !n.is_finite() || *n <= 0. || *n > 1_000_000.)
        {
            return Err("Invalid header/footer image crop".into());
        }
        let flip = style.get("flip").copied().unwrap_or("");
        if !matches!(flip, "" | "x" | "y" | "xy" | "yx" | "x y" | "y x") {
            return Err("Invalid header/footer image flip".into());
        }
        let sx = if flip.contains('x') { -1 } else { 1 };
        let sy = if flip.contains('y') { -1 } else { 1 };
        let tx = if sx < 0 { width } else { 0. };
        let ty = if sy < 0 { height } else { 0. };
        let content = if style.get("visibility") == Some(&"hidden") {
            String::new()
        } else {
            format!(
                r#"<g transform="translate({tx} {ty}) scale({sx} {sy})"><svg width="{width}" height="{height}" overflow="hidden"><image x="{}" y="{}" width="{iw}" height="{ih}" preserveAspectRatio="none" href="data:{kind};base64,{}"/></svg></g>"#,
                -left * iw,
                -top * ih,
                base64_encode(bytes)
            )
        };
        let svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">{content}</svg>"#
        );
        Ok(PrintHeaderImage {
            size: [width, height],
            svg,
        })
    }
}
