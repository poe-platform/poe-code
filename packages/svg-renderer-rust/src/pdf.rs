//! Vector SVG PDF export with transparent groups and embedded image masks.
use crate::{blend::Blend, png::validate, raster::Image, zlib};
pub fn encode(
    image: &Image,
    width_points: f64,
    height_points: f64,
    max_output_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    let pixels = validate(image)?;
    if !width_points.is_finite()
        || !height_points.is_finite()
        || width_points <= 0.
        || height_points <= 0.
    {
        return Err("PDF dimensions must be positive and finite");
    }
    let mut rgb = Vec::with_capacity(pixels * 3);
    let mut alpha = Vec::with_capacity(pixels);
    for pixel in image.rgba.as_chunks::<4>().0 {
        rgb.extend_from_slice(&pixel[..3]);
        alpha.push(pixel[3]);
    }
    let rgb = zlib::encode(&rgb, max_output_bytes)?;
    let alpha = zlib::encode(&alpha, max_output_bytes.saturating_sub(rgb.len()))?;
    let content = format!("q {width_points} 0 0 {height_points} 0 0 cm /I0 Do Q\n");
    let mut output = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut offsets = Vec::with_capacity(6);
    for (index, (header,stream)) in [
        ("<< /Type /Catalog /Pages 2 0 R >>".to_string(),None),
        ("<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),None),
        (format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width_points} {height_points}] /Resources << /XObject << /I0 4 0 R >> >> /Contents 6 0 R >>"),None),
        (format!("<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R /Filter /FlateDecode /Length {} >>",image.width,image.height,rgb.len()),Some(rgb.as_slice())),
        (format!("<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length {} >>",image.width,image.height,alpha.len()),Some(alpha.as_slice())),
        (format!("<< /Length {} >>",content.len()),Some(content.as_bytes())),
    ].into_iter().enumerate() {
        offsets.push(output.len());
        let start=format!("{} 0 obj\n{header}\n",index+1);
        let length=start.len()+stream.map_or(0,|bytes|bytes.len()+18)+7;
        if length>max_output_bytes.saturating_sub(output.len()) { return Err("PDF output byte limit exceeded"); }
        output.extend_from_slice(start.as_bytes());
        if let Some(stream)=stream { output.extend_from_slice(b"stream\n");output.extend_from_slice(stream);output.extend_from_slice(b"\nendstream\n"); }
        output.extend_from_slice(b"endobj\n");
    }
    let xref = output.len();
    let mut trailer = "xref\n0 7\n0000000000 65535 f \n".to_string();
    for offset in offsets {
        trailer.push_str(&format!("{offset:010} 00000 n \n"));
    }
    trailer.push_str(&format!(
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    if trailer.len() > max_output_bytes.saturating_sub(output.len()) {
        return Err("PDF output byte limit exceeded");
    }
    output.extend_from_slice(trailer.as_bytes());
    Ok(output)
}

use crate::raster::{Clip, Edge, Options, Paint, gradient::Gradient};

pub fn render(
    svg: &str,
    options: Options<'_>,
    max_output_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    let (_, document, _) =
        crate::raster::render_to(svg, options, Some(Document::new(max_output_bytes)))?;
    document.unwrap().finish()
}

pub(crate) struct Document {
    pub width: f64,
    pub height: f64,
    limit: usize,
    used: usize,
    content: Vec<String>,
    forms: Vec<(String, bool)>,
    states: Vec<(f64, Option<usize>, Blend)>,
    shadings: Vec<String>,
    images: Vec<(usize, usize, Vec<u8>, Vec<u8>)>,
}
fn number(value: f64) -> String {
    let value = format!("{value:.6}");
    let value = value.trim_end_matches('0').trim_end_matches('.');
    if value == "-0" {
        "0".into()
    } else {
        value.into()
    }
}
fn path(edges: &[Edge]) -> String {
    let mut out = String::new();
    let mut previous = None;
    for &(a, b) in edges {
        if previous != Some(a) {
            out.push_str(&format!("{} {} m\n", number(a.0), number(a.1)));
        }
        out.push_str(&format!("{} {} l\n", number(b.0), number(b.1)));
        previous = Some(b);
    }
    out
}
impl Document {
    fn new(limit: usize) -> Self {
        Self {
            width: 0.,
            height: 0.,
            limit,
            used: 0,
            content: vec![String::new()],
            forms: Vec::new(),
            states: Vec::new(),
            shadings: Vec::new(),
            images: Vec::new(),
        }
    }
    fn push(&mut self, text: &str) -> Result<(), &'static str> {
        self.used = self
            .used
            .checked_add(text.len())
            .ok_or("PDF output size overflow")?;
        if self.used > self.limit.saturating_mul(256).min(128 * 1024 * 1024) {
            return Err("PDF working output limit exceeded");
        }
        self.content.last_mut().unwrap().push_str(text);
        Ok(())
    }
    pub(crate) fn begin_group(&mut self) {
        self.content.push(String::new());
    }
    pub(crate) fn end_group(&mut self, opacity: f64, blend: Blend) -> Result<(), &'static str> {
        let content = self.content.pop().unwrap();
        let index = self.forms.len();
        self.forms.push((content, false));
        let state = self.state(opacity, None, blend);
        self.push(&format!("q /A{state} gs /F{index} Do Q\n"))
    }
    fn state(&mut self, alpha: f64, mask: Option<usize>, blend: Blend) -> usize {
        self.states
            .iter()
            .position(|state| *state == (alpha, mask, blend))
            .unwrap_or_else(|| {
                let i = self.states.len();
                self.states.push((alpha, mask, blend));
                i
            })
    }
    pub(crate) fn paint(
        &mut self,
        edges: &[Edge],
        paint: &Paint,
        gradient: Option<&Gradient>,
        clips: &[Clip],
    ) -> Result<(), &'static str> {
        self.push("q\n")?;
        for clip in clips {
            self.push(&path(&clip.edges))?;
            self.push(if clip.even_odd { "W* n\n" } else { "W n\n" })?;
        }
        self.push(&path(edges))?;
        if let Some(gradient) = gradient {
            self.push(if paint.even_odd { "W* n\n" } else { "W n\n" })?;
            if gradient.spread != "pad" {
                return Err("PDF repeating gradients are not supported");
            }
            let transform = gradient.inverse.inverse()?;
            let matrix = format!(
                "{} {} {} {} {} {} cm\n",
                number(transform.a),
                number(transform.b),
                number(transform.c),
                number(transform.d),
                number(transform.e),
                number(transform.f)
            );
            let color = self.shadings.len();
            self.shadings.push(shading(gradient, false));
            let alpha = if gradient.stops.iter().any(|(_, color)| color[3] != 255) {
                let index = self.shadings.len();
                self.shadings.push(shading(gradient, true));
                let form = self.forms.len();
                self.forms
                    .push((format!("q {matrix}/G{index} sh Q\n"), true));
                Some(form)
            } else {
                None
            };
            let state = self.state(paint.opacity * paint.fill_opacity, alpha, paint.blend);
            self.push(&format!("/A{state} gs\n{matrix}/G{color} sh\n"))?;
        } else if let Some(color) = paint.fill {
            let alpha = paint.opacity * paint.fill_opacity * f64::from(color[3]) / 255.;
            let state = self.state(alpha, None, paint.blend);
            self.push(&format!(
                "/A{state} gs {} {} {} rg\n{}\n",
                number(f64::from(color[0]) / 255.),
                number(f64::from(color[1]) / 255.),
                number(f64::from(color[2]) / 255.),
                if paint.even_odd { "f*" } else { "f" }
            ))?;
        }
        self.push("Q\n")
    }
    pub(crate) fn image(
        &mut self,
        image: &image_codecs_rust::image::DecodedImage,
        matrix: crate::raster::Matrix,
        opacity: f64,
        blend: Blend,
        clips: &[Clip],
    ) -> Result<(), &'static str> {
        let mut rgb = Vec::with_capacity(image.pixels.len() * 3);
        let mut alpha = Vec::with_capacity(image.pixels.len());
        for pixel in &image.pixels {
            rgb.extend_from_slice(&pixel[..3]);
            alpha.push(pixel[3]);
        }
        let rgb = zlib::encode(&rgb, self.limit)?;
        let alpha = zlib::encode(&alpha, self.limit.saturating_sub(rgb.len()))?;
        self.used = self
            .used
            .checked_add(rgb.len() + alpha.len())
            .ok_or("PDF output size overflow")?;
        if self.used > self.limit.saturating_mul(256).min(128 * 1024 * 1024) {
            return Err("PDF working output limit exceeded");
        }
        let index = self.images.len();
        self.images.push((image.width, image.height, rgb, alpha));
        self.push("q\n")?;
        for clip in clips {
            self.push(&path(&clip.edges))?;
            self.push(if clip.even_odd { "W* n\n" } else { "W n\n" })?;
        }
        let state = self.state(opacity, None, blend);
        let w = image.width as f64;
        let h = image.height as f64;
        self.push(&format!(
            "/A{state} gs {} {} {} {} {} {} cm /I{index} Do Q\n",
            number(matrix.a * w),
            number(matrix.b * w),
            number(-matrix.c * h),
            number(-matrix.d * h),
            number(matrix.c * h + matrix.e),
            number(matrix.d * h + matrix.f)
        ))
    }
    fn finish(self) -> Result<Vec<u8>, &'static str> {
        let mut objects = vec![Vec::new(); 5];
        let state_start = objects.len() + 1;
        let shading_start = state_start + self.states.len();
        let form_start = shading_start + self.shadings.len();
        let image_start = form_start + self.forms.len();
        for (alpha, mask, blend) in &self.states {
            let mask = mask.map_or("/SMask /None".into(), |i| {
                format!("/SMask << /S /Luminosity /G {} 0 R >>", form_start + i)
            });
            objects.push(
                format!(
                    "<< /Type /ExtGState /ca {} /CA {} /BM /{} {mask} >>",
                    number(*alpha),
                    number(*alpha),
                    blend.pdf_name()
                )
                .into_bytes(),
            );
        }
        for shading in self.shadings {
            objects.push(shading.into_bytes());
        }
        for (content, gray) in &self.forms {
            objects.push(stream(&format!("/Type /XObject /Subtype /Form /BBox [0 0 {} {}] /Resources 4 0 R /Group << /S /Transparency /I true /K false /CS /{} >>",number(self.width),number(self.height),if *gray{"DeviceGray"}else{"DeviceRGB"}),content.as_bytes(),self.limit)?);
        }
        for (i, (width, height, rgb, alpha)) in self.images.iter().enumerate() {
            let mask = image_start + i * 2 + 1;
            objects.push(format!("<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate true /SMask {mask} 0 R /Filter /FlateDecode /Length {} >>\nstream\n",rgb.len()).into_bytes());
            objects.last_mut().unwrap().extend_from_slice(rgb);
            objects
                .last_mut()
                .unwrap()
                .extend_from_slice(b"\nendstream");
            objects.push(format!("<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Interpolate true /Filter /FlateDecode /Length {} >>\nstream\n",alpha.len()).into_bytes());
            objects.last_mut().unwrap().extend_from_slice(alpha);
            objects
                .last_mut()
                .unwrap()
                .extend_from_slice(b"\nendstream");
        }
        let mut resources = String::from("<< /ExtGState << ");
        for i in 0..self.states.len() {
            resources.push_str(&format!("/A{i} {} 0 R ", state_start + i));
        }
        resources.push_str(">> /Shading << ");
        for i in shading_start..form_start {
            resources.push_str(&format!("/G{} {i} 0 R ", i - shading_start));
        }
        resources.push_str(">> /XObject << ");
        for i in 0..self.forms.len() {
            resources.push_str(&format!("/F{i} {} 0 R ", form_start + i));
        }
        for i in 0..self.images.len() {
            resources.push_str(&format!("/I{i} {} 0 R ", image_start + i * 2));
        }
        resources.push_str(">> >>");
        objects[0] = b"<< /Type /Catalog /Pages 2 0 R >>".to_vec();
        objects[1] = b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec();
        objects[2]=format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources 4 0 R /Contents 5 0 R >>",number(self.width),number(self.height)).into_bytes();
        objects[3] = resources.into_bytes();
        objects[4] = stream(
            "",
            format!(
                "q 1 0 0 -1 0 {} cm\n{}Q\n",
                number(self.height),
                self.content[0]
            )
            .as_bytes(),
            self.limit,
        )?;
        write_objects(objects, self.limit)
    }
}
fn shading(gradient: &Gradient, gray: bool) -> String {
    let mut stops = gradient.stops.clone();
    if stops.is_empty() {
        stops.push((0., [0; 4]));
    }
    if stops[0].0 > 0. {
        stops.insert(0, (0., stops[0].1));
    }
    if stops.last().unwrap().0 < 1. {
        stops.push((1., stops.last().unwrap().1));
    }
    let channels = |color: [u8; 4]| {
        if gray {
            number(f64::from(color[3]) / 255.)
        } else {
            color[..3]
                .iter()
                .map(|c| number(f64::from(*c) / 255.))
                .collect::<Vec<_>>()
                .join(" ")
        }
    };
    let segments: Vec<_> = stops
        .windows(2)
        .filter(|pair| pair[1].0 > pair[0].0)
        .collect();
    let mut functions = Vec::new();
    let mut bounds = Vec::new();
    for pair in &segments {
        functions.push(format!(
            "<< /FunctionType 2 /Domain [0 1] /C0 [{}] /C1 [{}] /N 1 >>",
            channels(pair[0].1),
            channels(pair[1].1)
        ));
        if pair[1].0 < 1. {
            bounds.push(number(pair[1].0));
        }
    }
    if functions.is_empty() {
        functions.push(format!(
            "<< /FunctionType 2 /Domain [0 1] /C0 [{}] /C1 [{}] /N 1 >>",
            channels(stops[0].1),
            channels(stops[0].1)
        ));
    }
    let function = if functions.len() == 1 {
        functions.pop().unwrap()
    } else {
        format!(
            "<< /FunctionType 3 /Domain [0 1] /Functions [{}] /Bounds [{}] /Encode [{}] >>",
            functions.join(" "),
            bounds.join(" "),
            vec!["0 1"; functions.len()].join(" ")
        )
    };
    let (kind, coords) = if let Some((r0, r1)) = gradient.radii {
        (
            3,
            vec![
                gradient.start.0,
                gradient.start.1,
                r0,
                gradient.end.0,
                gradient.end.1,
                r1,
            ],
        )
    } else {
        (
            2,
            vec![
                gradient.start.0,
                gradient.start.1,
                gradient.end.0,
                gradient.end.1,
            ],
        )
    };
    format!(
        "<< /ShadingType {kind} /ColorSpace /{} /Coords [{}] /Domain [0 1] /Function {function} /Extend [true true] >>",
        if gray { "DeviceGray" } else { "DeviceRGB" },
        coords.into_iter().map(number).collect::<Vec<_>>().join(" ")
    )
}
fn stream(extra: &str, bytes: &[u8], limit: usize) -> Result<Vec<u8>, &'static str> {
    let compressed = zlib::encode(bytes, limit)?;
    let mut output = format!(
        "<< {extra} /Length {} /Filter /FlateDecode >>\nstream\n",
        compressed.len()
    )
    .into_bytes();
    output.extend_from_slice(&compressed);
    output.extend_from_slice(b"\nendstream");
    Ok(output)
}
fn write_objects(objects: Vec<Vec<u8>>, limit: usize) -> Result<Vec<u8>, &'static str> {
    let mut output = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(output.len());
        let header = format!("{} 0 obj\n", i + 1);
        if object.len() + header.len() + 8 > limit.saturating_sub(output.len()) {
            return Err("PDF output byte limit exceeded");
        }
        output.extend_from_slice(header.as_bytes());
        output.extend_from_slice(object);
        output.extend_from_slice(b"\nendobj\n");
    }
    let start = output.len();
    let mut trailer = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    for offset in offsets {
        trailer.push_str(&format!("{offset:010} 00000 n \n"));
    }
    trailer.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n",
        objects.len() + 1
    ));
    if trailer.len() > limit.saturating_sub(output.len()) {
        return Err("PDF output byte limit exceeded");
    }
    output.extend_from_slice(trailer.as_bytes());
    Ok(output)
}
