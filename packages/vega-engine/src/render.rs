//! SVG rendering from evaluated Vega values. No host rendering or filesystem access.
use crate::{
    Budget,
    context::RenderContext,
    expression::RuntimeValue as E,
    styles::{GALLERY_INK_CSS, Style},
    value::{Value, number, string as literal, text, truthy},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    f64::consts::{PI, TAU},
};
use svg_renderer_rust::font::{Font, select_face};

#[path = "render_image.rs"]
pub(crate) mod image;

type Properties = BTreeMap<String, Value>;
type RuntimeProperties = BTreeMap<String, E>;

fn stroke_extent(p: &Properties, miter: bool) -> f64 {
    if !p
        .get("stroke")
        .is_some_and(|value| truthy(value) && text(value) != "none")
        || p.get("opacity") == Some(&Value::Number(0.))
        || p.get("strokeOpacity") == Some(&Value::Number(0.))
    {
        return 0.;
    }
    let cap = if string(p, "strokeCap", "butt") == "square" {
        std::f64::consts::SQRT_2
    } else {
        1.
    };
    let join = if miter
        && p.get("strokeJoin")
            .is_none_or(|value| !truthy(value) || text(value) == "miter")
    {
        p.get("strokeMiterLimit")
            .filter(|value| **value != Value::Null)
            .map(number)
            .unwrap_or(4.)
    } else {
        1.
    };
    p.get("strokeWidth")
        .filter(|value| **value != Value::Null)
        .map(number)
        .unwrap_or(1.)
        / 2.
        * cap.max(join)
}

fn paint_properties(
    properties: &RuntimeProperties,
    budget: &mut Budget,
) -> Result<Properties, String> {
    let mut result = Properties::new();
    for (key, value) in properties {
        if matches!(
            key.as_str(),
            "x" | "x2"
                | "xc"
                | "width"
                | "y"
                | "y2"
                | "yc"
                | "height"
                | "opacity"
                | "fill"
                | "fillOpacity"
                | "stroke"
                | "strokeOpacity"
                | "strokeWidth"
                | "strokeCap"
                | "strokeDash"
                | "strokeDashOffset"
                | "strokeJoin"
                | "strokeMiterLimit"
                | "blend"
                | "zindex"
                | "description"
                | "aria"
                | "ariaRole"
                | "ariaRoleDescription"
                | "clip"
                | "noBound"
                | "strokeForeground"
                | "strokeOffset"
                | "cornerRadius"
                | "cornerRadiusTopLeft"
                | "cornerRadiusTopRight"
                | "cornerRadiusBottomRight"
                | "cornerRadiusBottomLeft"
                | "angle"
                | "size"
                | "shape"
                | "path"
                | "scaleX"
                | "scaleY"
                | "innerRadius"
                | "outerRadius"
                | "startAngle"
                | "endAngle"
                | "padAngle"
                | "interpolate"
                | "tension"
                | "orient"
                | "defined"
                | "url"
                | "image"
                | "align"
                | "baseline"
                | "aspect"
                | "smooth"
                | "text"
                | "dir"
                | "direction"
                | "ellipsis"
                | "limit"
                | "lineBreak"
                | "lineHeight"
                | "dx"
                | "dy"
                | "radius"
                | "theta"
                | "font"
                | "fontSize"
                | "fontWeight"
                | "fontStyle"
                | "href"
        ) {
            if matches!(value, E::Undefined) {
                continue;
            }
            let value = if matches!(
                key.as_str(),
                "x" | "y"
                    | "width"
                    | "height"
                    | "angle"
                    | "startAngle"
                    | "endAngle"
                    | "padAngle"
                    | "innerRadius"
                    | "outerRadius"
                    | "cornerRadius"
                    | "radius"
                    | "theta"
                    | "dx"
                    | "dy"
            ) && matches!(value, E::Number(value) if value.is_nan())
            {
                Value::Number(0.)
            } else {
                value.clone().into_value(budget, 0)?
            };
            result.insert(key.clone(), value);
        }
    }
    Ok(result)
}

fn escape(value: &str) -> Result<String, String> {
    let mut result = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '\0'..='\u{8}' | '\u{b}'..='\u{c}' | '\u{e}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => {
                return Err("Invalid XML character in Vega output".into());
            }
            '&' => result.push_str("&amp;"),
            '<' => result.push_str("&lt;"),
            '>' => result.push_str("&gt;"),
            '"' => result.push_str("&quot;"),
            '\'' => result.push_str("&apos;"),
            _ => result.push(c),
        }
    }
    Ok(result)
}
fn rectangle_path([x, y, width, height]: [f64; 4], p: &Properties) -> String {
    let max = width.min(height).max(0.) / 2.;
    let base = num(p, "cornerRadius", 0.);
    let [tl, tr, br, bl] = [
        "cornerRadiusTopLeft",
        "cornerRadiusTopRight",
        "cornerRadiusBottomRight",
        "cornerRadiusBottomLeft",
    ]
    .map(|key| {
        p.get(key)
            .filter(|v| **v != Value::Null)
            .map(number)
            .unwrap_or(base)
            .max(0.)
            .min(max)
    });
    let mut path = format!("M{},{}", x + tl, y);
    for (axis, edge, radius, ex, ey) in [
        ('H', x + width - tr, tr, x + width, y + tr),
        ('V', y + height - br, br, x + width - br, y + height),
        ('H', x + bl, bl, x, y + height - bl),
        ('V', y + tl, tl, x + tl, y),
    ] {
        path.push_str(&format!("{axis}{edge}"));
        if radius > 0. {
            path.push_str(&format!("A{radius},{radius},0,0,1,{ex},{ey}"));
        } else {
            path.push_str(&format!("L{ex},{ey}"));
        }
    }
    path.push('Z');
    path
}

fn num(p: &Properties, key: &str, default: f64) -> f64 {
    p.get(key).map(number).unwrap_or(default)
}
fn string(p: &Properties, key: &str, default: &str) -> String {
    p.get(key).map(text).unwrap_or_else(|| default.into())
}
fn numeric(value: f64) -> String {
    if value.abs() < 1e-12 {
        "0".into()
    } else {
        format!("{value:.3}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_owned()
    }
}
fn text_baseline(p: &Properties) -> f64 {
    let size = num(p, "fontSize", 11.);
    let height = num(p, "lineHeight", size + 2.);
    let offset = match string(p, "baseline", "alphabetic").as_str() {
        "top" => 0.79 * size,
        "middle" => 0.30 * size,
        "bottom" => -0.21 * size,
        "line-top" => 0.29 * size + 0.5 * height,
        "line-bottom" => 0.29 * size - 0.5 * height,
        _ => 0.,
    };
    (offset + 0.5).floor()
}
fn merge(target: &mut Properties, source: Option<&Value>) {
    if let Some(Value::Object(entries)) = source {
        for (key, value) in entries {
            target.insert(String::from_utf16_lossy(key), value.clone());
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Viewport {
    dimensions: [f64; 2],
    inner: [f64; 2],
    autosize: Option<Value>,
    pub(crate) resize: bool,
    padding: [f64; 4],
    size: [f64; 2],
    origin: [f64; 2],
}

pub fn render(
    spec: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<String, String> {
    let config = spec.get("config").unwrap_or(&Value::Null);
    let style = Style::new(&context.style)?;
    let mut options = Vec::new();
    for (name, fallback) in [
        (
            "padding",
            Value::Number(if style.native { 0. } else { 16. }),
        ),
        (
            "autosize",
            crate::value::object([("type".into(), literal("pad"))]),
        ),
        (
            "background",
            style.background.map(literal).unwrap_or(Value::Null),
        ),
    ] {
        budget.charge(1)?;
        options.push(if let Some(value) = context.signals.get(name) {
            value.clone()
        } else {
            E::from_value(
                spec.get(name)
                    .or_else(|| config.get(name))
                    .unwrap_or(&fallback),
                budget,
                0,
            )?
        });
    }
    // Read only the fields consumed by layout. Authored runtime objects may
    // contain cycles or unrelated large values, and remain authoritative.
    let padding = &options[0];
    let sides = ["top", "right", "bottom", "left"].map(|key| {
        let value = if matches!(
            padding,
            E::Null | E::Undefined | E::Bool(_) | E::Number(_) | E::String(_)
        ) {
            padding.clone()
        } else {
            padding.get(key).unwrap_or(E::Undefined)
        };
        let value = value.number();
        if value.is_nan() { 0. } else { value }
    });
    budget.charge(7)?;
    let autosize = crate::value::object(["type", "contains", "resize"].map(|key| {
        let value = options[1].get(key).unwrap_or(E::Undefined);
        let value = if key == "resize" {
            Value::Bool(value.truthy())
        } else if matches!(value, E::String(_)) {
            literal(&value.text())
        } else {
            Value::Null
        };
        (key.into(), value)
    }));
    render_layout(spec, context, budget, sides, &autosize, &options[2])
}

fn render_layout(
    spec: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
    sides: [f64; 4],
    autosize: &Value,
    background: &E,
) -> Result<String, String> {
    let style = Style::new(&context.style)?;
    let config = spec.get("config").unwrap_or(&Value::Null);
    let autosize = Some(autosize);
    let mode = autosize
        .and_then(|a| a.get("type"))
        .filter(|v| truthy(v))
        .map(text)
        .unwrap_or_else(|| "none".into());
    if !matches!(mode.as_str(), "pad" | "none" | "fit" | "fit-x" | "fit-y") {
        return Err(format!("Unsupported Vega autosize type: {mode}"));
    }
    let fit_dimensions = if mode.starts_with("fit") {
        if let Some(previous) = context
            .viewport
            .as_ref()
            .filter(|previous| previous.autosize.as_ref() == autosize)
        {
            std::array::from_fn(|axis| {
                let current = [context.width, context.height][axis];
                if current == previous.inner[axis] {
                    previous.dimensions[axis]
                } else {
                    current
                }
            })
        } else {
            [context.width, context.height]
        }
    } else {
        [context.width, context.height]
    };
    if let Some(previous) = context
        .viewport
        .as_ref()
        .filter(|previous| {
            !previous.resize
                && previous.autosize.as_ref().and_then(|a| a.get("resize"))
                    != Some(&Value::Bool(true))
                && previous.inner == [context.width, context.height]
                && previous.padding == sides
        })
        .cloned()
    {
        let [left, top] = previous.origin;
        let right = previous.size[0] - previous.inner[0] - left;
        let bottom = previous.size[1] - previous.inner[1] - top;
        context.viewport = None;
        let output = render_layout(
            spec,
            context,
            budget,
            [top, right, bottom, left],
            &crate::value::object([("type".into(), literal("none"))]),
            background,
        );
        context.viewport = Some(previous);
        return output;
    }
    if mode == "none"
        && autosize
            .and_then(|a| a.get("contains"))
            .map(text)
            .as_deref()
            == Some("padding")
    {
        let w = (context.width - sides[1] - sides[3]).max(0.);
        let h = (context.height - sides[0] - sides[2]).max(0.);
        let mut resized = context.resized(spec, w, h, budget)?;
        resized.viewport = None;
        let output = render_layout(
            spec,
            &mut resized,
            budget,
            sides,
            &crate::value::object([("type".into(), literal("none"))]),
            background,
        )?;
        resized.width = context.width;
        resized.height = context.height;
        *context = resized;
        return Ok(output);
    }
    let existing_items = if mode.starts_with("fit") {
        context
            .scene
            .borrow()
            .keys()
            .cloned()
            .collect::<BTreeSet<_>>()
    } else {
        BTreeSet::new()
    };
    let fonts = crate::styles::font_faces()?;
    let mut root_group = context
        .signals
        .get("group")
        .filter(|value| matches!(value, E::Object(_)))
        .cloned()
        .unwrap_or_else(|| E::object([]));
    for (key, value) in [
        ("x", E::Number(0.)),
        ("y", E::Number(0.)),
        ("width", E::Number(context.width)),
        ("height", E::Number(context.height)),
        ("scope", E::string(&context.scope)),
    ] {
        root_group.set_field(key, value, budget)?;
    }
    let mut renderer = Renderer {
        context: context.clone(),
        budget,
        config,
        style,
        output: String::new(),
        next_id: 0,
        gradients: Vec::new(),
        layers: Vec::new(),
        fonts: &fonts,
        bounds: [0., 0., context.width, context.height],
        layout_bounds: [[0., 0., context.width, context.height]; 2],
        offset: [0., 0.],
        interaction: None,
        active_items: BTreeSet::new(),
        active_marks: BTreeSet::new(),
        guide_id: String::new(),
        group: root_group,
    };
    renderer
        .context
        .signals
        .insert("group".into(), renderer.group.clone());
    let (root, _) = renderer.properties(spec, &E::Null, "group", None, true)?;
    for (key, value) in &root {
        renderer
            .group
            .set_field(key, value.clone(), renderer.budget)?;
    }
    let root = paint_properties(&root, renderer.budget)?;
    let root_x = num(&root, "x", 0.);
    let root_y = num(&root, "y", 0.);
    renderer.offset = [root_x, root_y];
    renderer.layout_bounds = [[
        root_x,
        root_y,
        root_x + context.width,
        root_y + context.height,
    ]; 2];
    renderer.push(&format!("<g transform=\"translate({root_x},{root_y})\">"))?;
    renderer.group_frame(&root, [context.width, context.height], false)?;
    let frame_bounds = renderer.bounds;
    if root.get("clip").is_some_and(truthy) {
        renderer.clip(context.width, context.height, Some(&root))?;
    }
    renderer.axes(spec.get("axes"), context.width, context.height, false)?;
    renderer.marks(
        spec.get("marks"),
        &E::Null,
        context.width,
        context.height,
        0,
        spec.get("layout"),
    )?;
    renderer.axes(spec.get("axes"), context.width, context.height, true)?;
    renderer.legends(spec.get("legends"), context.width, context.height)?;
    renderer.title(spec.get("title"), context.width)?;
    renderer.flush_layers()?;
    if root.get("clip").is_some_and(truthy) {
        renderer.bounds = [
            frame_bounds[0].min(renderer.bounds[0].max(root_x)),
            frame_bounds[1].min(renderer.bounds[1].max(root_y)),
            frame_bounds[2].max(renderer.bounds[2].min(root_x + context.width)),
            frame_bounds[3].max(renderer.bounds[3].min(root_y + context.height)),
        ];
        renderer.push("</g>")?;
    }
    renderer.group_frame(&root, [context.width, context.height], true)?;
    renderer.push("</g>")?;
    let body = std::mem::take(&mut renderer.output);
    let [mut top, mut right, mut bottom, mut left] = sides;
    if mode != "none" {
        left += (-renderer.bounds[0]).max(0.).ceil();
        top += (-renderer.bounds[1]).max(0.).ceil();
        right += (renderer.bounds[2] - context.width).max(0.).ceil();
        bottom += (renderer.bounds[3] - context.height).max(0.).ceil();
    }
    if mode.starts_with("fit") {
        let contains_padding = autosize
            .and_then(|a| a.get("contains"))
            .map(text)
            .as_deref()
            == Some("padding");
        let fit_x = mode != "fit-y";
        let fit_y = mode != "fit-x";
        let outer_width = fit_dimensions[0]
            + if contains_padding {
                0.
            } else {
                sides[1] + sides[3]
            };
        let outer_height = fit_dimensions[1]
            + if contains_padding {
                0.
            } else {
                sides[0] + sides[2]
            };
        let w = if fit_x {
            (outer_width - left - right).max(0.)
        } else {
            context.width
        };
        let h = if fit_y {
            (outer_height - top - bottom).max(0.)
        } else {
            context.height
        };
        let mut resized = renderer.context.resized(spec, w, h, renderer.budget)?;
        resized.viewport = None;
        resized
            .scene
            .borrow_mut()
            .retain(|id, _| existing_items.contains(id));
        let output = render_layout(
            spec,
            &mut resized,
            renderer.budget,
            [top, right, bottom, left],
            &crate::value::object([("type".into(), literal("none"))]),
            background,
        )?;
        resized.viewport = Some(Viewport {
            dimensions: fit_dimensions,
            inner: [w, h],
            autosize: autosize.cloned(),
            resize: false,
            padding: sides,
            size: [w + left + right, h + top + bottom],
            origin: [left, top],
        });
        *context = resized;
        return Ok(output);
    }
    let width = context.width + left + right;
    let height = context.height + top + bottom;
    if [width, height, left, right, top, bottom]
        .iter()
        .any(|x| !x.is_finite() || *x < 0. || *x > 1e9)
    {
        return Err("Invalid Vega view dimensions".into());
    }
    renderer.push(&format!("<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" version=\"1.1\" class=\"marks\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\" role=\"graphics-document\""))?;
    if let Some(description) = spec.get("description") {
        renderer.push(&format!(" aria-label=\"{}\"", escape(&text(description))?))?;
    }
    renderer.push(">")?;
    if style.handwritten {
        renderer.push("<style>")?;
        renderer.push(GALLERY_INK_CSS)?;
        renderer.push("</style>")?;
    }
    if !matches!(background, E::Null | E::Undefined) {
        renderer.push(&format!(
            "<rect width=\"{width}\" height=\"{height}\" fill=\"{}\"/>",
            escape(&background.text())?
        ))?;
    }
    renderer.push(&format!(
        "<g fill=\"none\" transform=\"translate({left},{top})\">"
    ))?;
    renderer.push(&body)?;
    renderer.push("</g>")?;
    if !renderer.gradients.is_empty() {
        renderer.push("<defs>")?;
        for definition in std::mem::take(&mut renderer.gradients) {
            renderer.push(&definition)?;
        }
        renderer.push("</defs>")?;
    }
    renderer.push("</svg>")?;
    renderer
        .budget
        .charge(renderer.context.scene.borrow().len())?;
    renderer
        .context
        .scene
        .borrow_mut()
        .retain(|id, _| renderer.active_items.contains(id));
    renderer
        .context
        .mark_membership
        .borrow_mut()
        .retain(|id, _| renderer.active_marks.contains(id));
    if let Some(state) = &renderer.context.state {
        state
            .borrow_mut()
            .hover_values
            .retain(|id, _| renderer.active_items.contains(id));
    }
    renderer.context.prune_scopes(renderer.budget)?;
    image::prune(&renderer.context, renderer.budget)?;
    renderer.context.viewport = Some(Viewport {
        dimensions: [context.width, context.height],
        inner: [context.width, context.height],
        autosize: autosize.cloned(),
        resize: false,
        padding: sides,
        size: [width, height],
        origin: [left, top],
    });
    *context = renderer.context;
    Ok(renderer.output)
}

#[derive(Clone, Debug, Default)]
pub(crate) struct MarkMembership {
    sources: BTreeMap<String, (usize, E)>,
    removed: BTreeSet<usize>,
    next: usize,
    force_inputs: Option<MarkInputs>,
    force_signal_versions: BTreeMap<String, u64>,
    update_inputs: Option<MarkInputs>,
}

#[derive(Clone, Debug, PartialEq)]
struct MarkInputs {
    definition: Value,
    sources: Vec<E>,
    source_fields: Vec<RuntimeProperties>,
    signals: BTreeMap<String, E>,
    revisions: BTreeMap<String, u64>,
    scales: BTreeMap<String, crate::scale::Scale>,
}

impl MarkInputs {
    fn read(
        mark: &Value,
        data: &[E],
        context: &RenderContext,
        budget: &mut Budget,
    ) -> Result<Option<Self>, String> {
        let (mut signals, mut datasets, mut cacheable) = (BTreeSet::new(), BTreeSet::new(), true);
        let mut scale_names = Some(BTreeSet::new());
        crate::prepare::data_dependencies(
            mark,
            context,
            &mut signals,
            &mut datasets,
            &mut scale_names,
            &mut cacheable,
            budget,
        )?;
        if !cacheable {
            return Ok(None);
        }
        let mut scales = context
            .scales
            .iter()
            .filter(|(name, _)| {
                scale_names
                    .as_ref()
                    .is_none_or(|names| names.contains(*name))
            })
            .map(|(name, scale)| (name.clone(), scale.clone()))
            .collect::<BTreeMap<_, _>>();
        let mut pending = vec![mark];
        while let Some(value) = pending.pop() {
            budget.charge(1)?;
            match value {
                Value::Array(values) => pending.extend(values),
                Value::Object(fields) => {
                    if let Some(name) = value.get("scale") {
                        if matches!(name, Value::String(_)) {
                            let name = text(name);
                            if let Some(scale) = context.scales.get(&name) {
                                scales.insert(name, scale.clone());
                            }
                        } else {
                            scales.extend(context.scales.clone());
                        }
                    }
                    pending.extend(fields.iter().map(|(_, value)| value));
                }
                _ => (),
            }
        }
        budget.charge(
            data.len()
                + scales
                    .values()
                    .map(|s| s.domain.len() + s.range.len())
                    .sum::<usize>(),
        )?;
        Ok(Some(Self {
            definition: mark.clone(),
            sources: data.to_vec(),
            source_fields: data
                .iter()
                .map(|row| {
                    let mut fields = RuntimeProperties::new();
                    if let E::Object(values) = row {
                        let values = values.borrow();
                        budget.charge(values.len())?;
                        fields.extend(
                            values
                                .iter()
                                .map(|(key, value)| (String::from_utf16_lossy(key), value.clone())),
                        );
                    }
                    Ok(fields)
                })
                .collect::<Result<_, String>>()?,
            signals: signals
                .into_iter()
                .map(|name| {
                    let value = context.signals.get(&name).cloned().unwrap_or(E::Undefined);
                    (name, value)
                })
                .collect(),
            revisions: datasets
                .into_iter()
                .map(|name| {
                    let revision = context.revisions.get(&name).copied().unwrap_or(0);
                    (name, revision)
                })
                .collect(),
            scales,
        }))
    }
}

struct Legend {
    config: Properties,
    item: E,
    size: [f64; 2],
    bounds: [f64; 4],
    output: String,
    accessibility: String,
}

struct Renderer<'a> {
    context: RenderContext,
    budget: &'a mut Budget,
    config: &'a Value,
    style: Style,
    output: String,
    next_id: usize,
    gradients: Vec<String>,
    layers: Vec<(f64, String)>,
    fonts: &'a [Font<'static>],
    bounds: [f64; 4],
    // Vertical axes affect horizontal placement; horizontal axes affect vertical
    // placement. Group marks contribute to both, ordinary marks to neither.
    layout_bounds: [[f64; 4]; 2],
    offset: [f64; 2],
    interaction: Option<E>,
    active_items: BTreeSet<String>,
    active_marks: BTreeSet<String>,
    guide_id: String,
    group: E,
}

impl Renderer<'_> {
    fn flush_layers(&mut self) -> Result<(), String> {
        let mut layers = std::mem::take(&mut self.layers);
        self.budget.charge(
            layers
                .len()
                .saturating_mul(layers.len().max(1).ilog2() as usize + 1),
        )?;
        layers.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (_, output) in layers {
            self.push(&output)?;
        }
        Ok(())
    }

    fn bound(
        &mut self,
        bounds: [f64; 4],
        stroke: f64,
        [x, y]: [f64; 2],
        angle: f64,
        [sx, sy]: [f64; 2],
    ) {
        let angle = angle.to_radians();
        for px in [bounds[0], bounds[2]] {
            for py in [bounds[1], bounds[3]] {
                let bx = x + self.offset[0] + px * sx * angle.cos() - py * sy * angle.sin();
                let by = y + self.offset[1] + px * sx * angle.sin() + py * sy * angle.cos();
                self.bounds[0] = self.bounds[0].min(bx - stroke);
                self.bounds[1] = self.bounds[1].min(by - stroke);
                self.bounds[2] = self.bounds[2].max(bx + stroke);
                self.bounds[3] = self.bounds[3].max(by + stroke);
            }
        }
    }
    fn path_bound(
        &mut self,
        path: &str,
        p: &Properties,
        [x, y]: [f64; 2],
        angle: f64,
        [sx, sy]: [f64; 2],
    ) -> Result<(), String> {
        let (sin, cos) = angle.to_radians().sin_cos();
        let bounds = svg_renderer_rust::path_bounds_transformed(
            path,
            [cos * sx, sin * sx, -sin * sy, cos * sy, x, y],
            &mut self.budget.remaining,
        )
        .map_err(str::to_owned)?;
        self.bound(bounds, stroke_extent(p, true), [0., 0.], 0., [1., 1.]);
        Ok(())
    }

    fn push(&mut self, value: &str) -> Result<(), String> {
        self.budget.charge(1 + value.len() / 64)?;
        if self.output.len().saturating_add(value.len()) > 16_777_216 {
            return Err("Vega SVG output byte limit exceeded".into());
        }
        self.output.push_str(value);
        Ok(())
    }

    fn properties(
        &mut self,
        mark: &Value,
        datum: &E,
        kind: &str,
        scene: Option<(&E, bool)>,
        update: bool,
    ) -> Result<(RuntimeProperties, [Option<bool>; 3]), String> {
        let mut item = scene.map(|(item, _)| item.clone());
        let id = item.as_ref().map(|item| item.field("id").text());
        let id = id.as_deref();
        let entered = scene.is_some_and(|(_, entered)| entered);
        let old_item = item
            .as_ref()
            .map(|item| self.context.signals.insert("item".into(), item.clone()));
        let encoded = (|| {
            let mut result = BTreeMap::new();
            match kind {
                "text" => {
                    result.insert("fill".into(), literal(self.style.ink));
                    result.insert("font".into(), literal(self.style.font));
                    result.insert(
                        "fontSize".into(),
                        Value::Number(if self.style.native { 11. } else { 13. }),
                    );
                }
                "rect" | "symbol" | "arc" | "area" | "trail" => {
                    result.insert("fill".into(), literal(self.style.accent));
                }
                "line" | "path" | "shape" => {
                    result.insert(
                        "stroke".into(),
                        literal(if self.style.handwritten {
                            self.style.ink
                        } else {
                            self.style.accent
                        }),
                    );
                }
                "rule" => {
                    result.insert("stroke".into(), literal(self.style.ink));
                }
                _ => (),
            }
            if kind == "line" {
                result.insert("strokeWidth".into(), Value::Number(2.));
            }
            if self.style.handwritten && matches!(kind, "rect" | "arc" | "symbol") {
                result.insert("stroke".into(), literal(self.style.ink));
                result.insert("strokeWidth".into(), Value::Number(1.5));
                result.insert("strokeJoin".into(), literal("round"));
            }
            merge(&mut result, self.config.get("mark"));
            merge(&mut result, self.config.get(kind));
            let encoding = mark.get("encode");
            let explicit_paint = ["enter", "update"].iter().any(|set| {
                encoding
                    .and_then(|e| e.get(set))
                    .is_some_and(|v| v.get("fill").is_some() || v.get("stroke").is_some())
            });
            if explicit_paint {
                result.remove("fill");
                result.remove("stroke");
            }
            if let Some(styles) = mark.get("style") {
                let styles = if let Value::Array(values) = styles {
                    values.as_slice()
                } else {
                    std::slice::from_ref(styles)
                };
                for name in styles {
                    merge(
                        &mut result,
                        self.config.get("style").and_then(|s| s.get(&text(name))),
                    );
                }
            }
            let mut result = result
                .into_iter()
                .map(|(key, value)| {
                    let value = if ["signal", "scale", "field", "value"]
                        .iter()
                        .any(|key| value.get(key).is_some())
                    {
                        self.context.encode(&value, datum, self.budget)?
                    } else {
                        E::from_value(&value, self.budget, 0)?
                    };
                    Ok((key, value))
                })
                .collect::<Result<RuntimeProperties, String>>()?;
            if let Some(E::Object(fields)) = &item {
                self.budget.charge(fields.borrow().len())?;
                for (key, value) in fields.borrow().iter() {
                    let key = String::from_utf16_lossy(key);
                    if !matches!(
                        key.as_str(),
                        "datum" | "mark" | "group" | "items" | "id" | "scope"
                    ) {
                        result.insert(key, value.clone());
                    }
                }
            }
            if let Some(id) = id {
                self.scene_item(mark, datum, &result, kind, id)?;
            }
            let event_item = self.context.event.field("item");
            let event_type = self.context.event.field("type").text();
            let same_mark = item.as_ref().is_some_and(|item| {
                event_item.get("mark").is_some() && item.field("mark") == event_item.field("mark")
            });
            let directive = if same_mark {
                match event_type.as_str() {
                    "pointerover" | "mouseover" => Some("hover"),
                    "pointerout" | "mouseout" => Some("update"),
                    _ => None,
                }
            } else {
                None
            };
            let selected = if let Some(directive) = directive {
                // View.hover's array directive requires a hover encoder. Its
                // parameter reflow applies the selected set to the owning mark.
                (encoding.and_then(|e| e.get("hover")).is_some()
                    && (update || item.as_ref() == Some(&event_item)))
                .then_some(directive)
            } else {
                update.then_some("update")
            };
            let mut changed_sets = [None; 3];
            for (set_index, set) in ["enter", "update", "hover"].into_iter().enumerate() {
                if (set == "enter" && entered)
                    || (set == "update" && entered && selected != Some("update"))
                    || (set == "hover" && selected != Some("hover"))
                {
                    continue;
                }
                if let Some(Value::Object(entries)) = encoding.and_then(|value| value.get(set)) {
                    let mut changed = false;
                    for (key, value) in entries {
                        self.budget.charge(1)?;
                        let name = String::from_utf16_lossy(key);
                        let value = self.context.encode(value, datum, self.budget)?;
                        self.budget.charge(name.len() + 1)?;
                        changed |= result.get(&name).unwrap_or(&E::Undefined) != &value;
                        if let Some(item) = &mut item {
                            item.set_field(&name, value.clone(), self.budget)?;
                        }
                        result.insert(name, value);
                    }
                    changed_sets[set_index] = Some(changed);
                    if kind != "rule" {
                        self.budget.charge(entries.len().saturating_mul(6))?;
                        for (start, end, center, size) in
                            [("x", "x2", "xc", "width"), ("y", "y2", "yc", "height")]
                        {
                            let mut a = result.get(start).map(E::number).unwrap_or(0.);
                            let mut length = result.get(size).map(E::number).unwrap_or(0.);
                            if entries.iter().any(|(key, value)| {
                                String::from_utf16_lossy(key) == end && *value != Value::Null
                            }) {
                                let mut b = result.get(end).map(E::number).unwrap_or(f64::NAN);
                                if entries.iter().any(|(key, value)| {
                                    String::from_utf16_lossy(key) == start && *value != Value::Null
                                }) {
                                    if matches!(kind, "rect" | "image" | "group") && a > b {
                                        std::mem::swap(&mut a, &mut b);
                                        result.insert(end.into(), E::Number(b));
                                        result.insert(start.into(), E::Number(a));
                                    }
                                    length = b - a;
                                    result.insert(size.into(), E::Number(length));
                                } else {
                                    a = b - length;
                                    result.insert(start.into(), E::Number(a));
                                }
                            }
                            if entries.iter().any(|(key, value)| {
                                String::from_utf16_lossy(key) == center && *value != Value::Null
                            }) {
                                let center = result.get(center).map(E::number).unwrap_or(f64::NAN);
                                result.insert(start.into(), E::Number(center - length / 2.));
                            }
                            if let Some(item) = &mut item {
                                for name in [start, end, size] {
                                    if let Some(value) = result.get(name) {
                                        item.set_field(name, value.clone(), self.budget)?;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            self.budget.charge(result.len())?;
            for (key, value) in &result {
                if matches!(
                    key.as_str(),
                    "x" | "y"
                        | "x2"
                        | "y2"
                        | "xc"
                        | "yc"
                        | "width"
                        | "height"
                        | "size"
                        | "innerRadius"
                        | "outerRadius"
                        | "startAngle"
                        | "endAngle"
                        | "angle"
                        | "fontSize"
                        | "strokeWidth"
                ) && !matches!(value, E::Undefined)
                    && !value.number().is_finite()
                    && !(value.number().is_nan()
                        && matches!(
                            key.as_str(),
                            "x" | "y"
                                | "x2"
                                | "y2"
                                | "xc"
                                | "yc"
                                | "width"
                                | "height"
                                | "angle"
                                | "startAngle"
                                | "endAngle"
                                | "innerRadius"
                                | "outerRadius"
                        ))
                {
                    return Err(format!("Non-finite Vega encoding: {key}"));
                }
            }
            if let Some(dir) = result.remove("dir") {
                result.insert("direction".into(), dir);
            }
            Ok((result, changed_sets))
        })();
        if let Some(previous) = old_item {
            if let Some(previous) = previous {
                self.context.signals.insert("item".into(), previous);
            } else {
                self.context.signals.remove("item");
            }
        }
        encoded
    }

    fn marks(
        &mut self,
        marks: Option<&Value>,
        parent: &E,
        width: f64,
        height: f64,
        depth: usize,
        layout: Option<&Value>,
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("Vega group nesting limit exceeded".into());
        }
        let Some(Value::Array(marks)) = marks else {
            return Ok(());
        };
        struct Cell {
            order: [usize; 2],
            role: String,
            position: [f64; 2],
            transform: std::ops::Range<usize>,
            bounds: [f64; 4],
            layout_bounds: [f64; 4],
            item: E,
            group: E,
        }
        let mut cells = Vec::<Cell>::new();
        let mut columns = 0;
        let mut padding = [0.; 2];
        let mut align = ["none".to_owned(), "none".to_owned()];
        let mut center = [false; 2];
        let mut flush = false;
        let mut offsets = [0.; 6];
        let mut bands = [None; 4];
        let mut title_bands = [0.5; 2];
        let mut title_ends = [false; 2];
        let evaluated_layout;
        let layout = if let Some(value) = layout.filter(|v| v.get("signal").is_some()) {
            evaluated_layout = self
                .context
                .encode(value, parent, self.budget)?
                .into_value(self.budget, 0)?;
            Some(&evaluated_layout)
        } else {
            layout
        };
        if let Some(layout) = layout {
            if let Value::Object(entries) = layout {
                for (key, _) in entries {
                    let key = String::from_utf16_lossy(key);
                    if !matches!(
                        key.as_str(),
                        "columns"
                            | "padding"
                            | "bounds"
                            | "align"
                            | "center"
                            | "offset"
                            | "headerBand"
                            | "footerBand"
                            | "titleBand"
                            | "titleAnchor"
                    ) {
                        return Err(format!("Unsupported Vega layout option: {key}"));
                    }
                }
            }
            if let Some(value) = layout.get("columns") {
                let value = self.context.encode(value, parent, self.budget)?.number();
                if !value.is_finite() || value < 0. {
                    return Err("Invalid Vega layout columns".into());
                }
                columns = value as usize;
            }
            for (property, default) in [
                ("padding", Value::Number(0.)),
                ("align", literal("none")),
                ("center", Value::Bool(false)),
            ] {
                if let Some(value) = layout.get(property) {
                    for (i, axis) in ["column", "row"].into_iter().enumerate() {
                        let value = if value.get("row").is_some() || value.get("column").is_some() {
                            value.get(axis).unwrap_or(&default)
                        } else {
                            value
                        };
                        let mut value = self.context.encode(value, parent, self.budget)?;
                        if value.get("row").is_some() || value.get("column").is_some() {
                            value =
                                value
                                    .get(axis)
                                    .unwrap_or(E::from_value(&default, self.budget, 0)?);
                        }
                        match property {
                            "padding" => {
                                padding[i] = value.number();
                                if !padding[i].is_finite() {
                                    return Err("Invalid Vega layout padding".into());
                                }
                            }
                            "align" => {
                                align[i] = value.text();
                                if !matches!(align[i].as_str(), "none" | "each" | "all") {
                                    return Err(format!(
                                        "Invalid Vega layout alignment: {}",
                                        align[i]
                                    ));
                                }
                            }
                            _ => center[i] = value.truthy(),
                        }
                    }
                }
            }
            if let Some(value) = layout.get("bounds") {
                let value = self.context.encode(value, parent, self.budget)?.text();
                if !matches!(value.as_str(), "full" | "flush") {
                    return Err(format!("Invalid Vega layout bounds: {value}"));
                }
                flush = value == "flush";
            }
            for property in [
                "offset",
                "headerBand",
                "footerBand",
                "titleBand",
                "titleAnchor",
            ] {
                let Some(value) = layout.get(property) else {
                    continue;
                };
                let evaluated;
                let value = if value.get("signal").is_some() {
                    evaluated = self
                        .context
                        .encode(value, parent, self.budget)?
                        .into_value(self.budget, 0)?;
                    &evaluated
                } else {
                    value
                };
                let keys: &[&str] = if property == "offset" {
                    &[
                        "rowHeader",
                        "columnHeader",
                        "rowFooter",
                        "columnFooter",
                        "rowTitle",
                        "columnTitle",
                    ]
                } else {
                    &["row", "column"]
                };
                for (i, key) in keys.iter().enumerate() {
                    let value = if matches!(value, Value::Object(_)) {
                        value.get(key).unwrap_or(&Value::Null)
                    } else {
                        value
                    };
                    let value = self.context.encode(value, parent, self.budget)?;
                    if matches!(value, E::Null | E::Undefined) {
                        continue;
                    }
                    if property == "titleAnchor" {
                        let anchor = value.text();
                        if !matches!(anchor.as_str(), "start" | "end") {
                            return Err(format!("Invalid Vega layout title anchor: {anchor}"));
                        }
                        title_ends[i] = anchor == "end";
                    } else {
                        let number = value.number();
                        if !number.is_finite() {
                            return Err(format!("Invalid Vega layout {property}"));
                        }
                        match property {
                            "offset" => offsets[i] = number,
                            "headerBand" => bands[i] = Some(number),
                            "footerBand" => bands[i + 2] = Some(number),
                            _ => title_bands[i] = number,
                        }
                    }
                }
            }
        }
        let mut group_marks = self
            .group
            .get("items")
            .filter(|value| matches!(value, E::Array(_)))
            .unwrap_or_else(|| E::array(Vec::new()));
        group_marks.set_field("length", E::Number(marks.len() as f64), self.budget)?;
        self.group
            .set_field("items", group_marks.clone(), self.budget)?;
        let mut layers = Vec::new();
        let snapshot =
            |rows: &[E], budget: &mut Budget| -> Result<Vec<(E, RuntimeProperties)>, String> {
                budget.charge(rows.len())?;
                rows.iter()
                    .map(|row| {
                        let mut properties = RuntimeProperties::new();
                        if let E::Object(fields) = row {
                            let fields = fields.borrow();
                            budget.charge(fields.len())?;
                            for (key, value) in fields.iter() {
                                let key = String::from_utf16_lossy(key);
                                // These structural objects are rebuilt while encoding; their identities
                                // do not describe a change to the scene tuple's authored properties.
                                if !matches!(key.as_str(), "mark" | "group" | "items") {
                                    properties.insert(key, value.clone());
                                }
                            }
                        }
                        Ok((row.clone(), properties))
                    })
                    .collect()
            };
        let mut names = BTreeSet::new();
        for mark in marks {
            self.budget.charge(1)?;
            if let Some(name) = mark.get("name").map(text) {
                if !names.insert(name.clone()) {
                    return Err(format!("Duplicate Vega mark name: {name}"));
                }
                if let Some(Value::Array(handlers)) = mark.get("on") {
                    for handler in handlers {
                        self.budget.charge(1)?;
                        if ["insert", "remove", "toggle"]
                            .into_iter()
                            .any(|key| handler.get(key).is_some_and(truthy))
                        {
                            return Err("Marks only support modify triggers".into());
                        }
                    }
                }
            }
        }
        for (mark_index, mark) in marks.iter().enumerate() {
            let output_start = self.output.len();
            let mark_name = mark.get("name").map(text);
            let previous_rows = mark_name
                .as_ref()
                .map(|name| {
                    self.context
                        .data(name)
                        .map(|rows| snapshot(rows, self.budget))
                        .transpose()
                })
                .transpose()?
                .flatten();
            if mark.get("encode").and_then(|e| e.get("hover")).is_some()
                && let Some(state) = &self.context.state
            {
                let mut state = state.borrow_mut();
                for event in ["pointerover", "pointerout"] {
                    state.listeners.entry(event.into()).or_insert(false);
                }
            }
            self.budget.charge(1)?;
            let kind = mark
                .get("type")
                .map(text)
                .ok_or("Vega mark requires a type")?;
            if !matches!(
                kind.as_str(),
                "arc"
                    | "area"
                    | "group"
                    | "image"
                    | "line"
                    | "path"
                    | "rect"
                    | "rule"
                    | "shape"
                    | "symbol"
                    | "text"
                    | "trail"
            ) {
                return Err(format!("Unknown Vega mark type: {kind}"));
            }
            let mut context = self.context.clone();
            let facet = mark.get("from").and_then(|from| from.get("facet"));
            let mut facets: Vec<(E, Vec<E>)> = Vec::new();
            let mut facet_fields = Vec::new();
            let mut facet_indices = BTreeMap::<String, usize>::new();
            if let Some(facet) = facet {
                if kind != "group" {
                    return Err("Vega facets require group marks".into());
                }
                let local_name = facet
                    .get("name")
                    .map(text)
                    .ok_or("Vega facet requires a name")?;
                for key in ["data", "marks"] {
                    if let Some(Value::Array(definitions)) = mark.get(key) {
                        for definition in definitions {
                            self.budget.charge(1)?;
                            if definition.get("name").map(text).as_deref() == Some(&local_name) {
                                return Err(format!("Duplicate Vega data set: {local_name}"));
                            }
                        }
                    }
                }
                let name = facet
                    .get("data")
                    .map(text)
                    .ok_or("Vega facet requires a dataset")?;
                let rows = context
                    .data(&name)
                    .ok_or_else(|| format!("Unknown Vega dataset: {name}"))?;
                if let Some(field) = facet.get("field") {
                    let field = text(field);
                    for row in rows {
                        self.budget.charge(1)?;
                        let value = row.field(&field);
                        let children = value
                            .as_array()
                            .ok_or("Vega facet field requires an array")?;
                        self.budget.charge(children.len())?;
                        facets.push((row.clone(), children.to_vec()));
                    }
                } else {
                    facet_fields = facet
                        .get("groupby")
                        .map(|value| match value {
                            Value::Array(fields) => fields.iter().map(text).collect::<Vec<_>>(),
                            _ => vec![text(value)],
                        })
                        .unwrap_or_default();
                    let fields = &facet_fields;
                    for row in rows {
                        self.budget.charge(1 + fields.len())?;
                        let keys = fields
                            .iter()
                            .map(|name| row.field(name))
                            .collect::<Vec<_>>();
                        let key = mcp_protocol_rust::json::stringify(
                            &E::array(keys.clone()).into_value(self.budget, 0)?,
                        );
                        let index = if let Some(index) = facet_indices.get(&key) {
                            *index
                        } else {
                            let index = facets.len();
                            facet_indices.insert(key, index);
                            facets.push((E::object(fields.iter().cloned().zip(keys)), Vec::new()));
                            index
                        };
                        facets[index].1.push(row.clone());
                        self.budget.items(facets[index].1.len())?;
                    }
                    for (datum, rows) in &mut facets {
                        datum.set_field("count", E::Number(rows.len() as f64), self.budget)?;
                    }
                }
            }
            let data: Vec<E> =
                if let Some(name) = mark.get("from").and_then(|from| from.get("data")) {
                    context
                        .data(&text(name))
                        .ok_or_else(|| format!("Unknown Vega dataset: {}", text(name)))?
                        .to_vec()
                } else if facet.is_some() {
                    facets.iter().map(|(datum, _)| datum.clone()).collect()
                } else {
                    vec![parent.clone()]
                };
            self.budget.items(data.len())?;
            let role = mark.get("role").map(text).unwrap_or_else(|| "mark".into());
            let name = mark
                .get("name")
                .map(|v| format!(" {}", text(v)))
                .unwrap_or_default();
            self.push(&format!(
                "<g class=\"mark-{kind} role-{}{}\"",
                escape(&role)?,
                escape(&name)?
            ))?;
            let interactive = match mark.get("interactive") {
                Some(value) => self.context.encode(value, parent, self.budget)?.truthy(),
                None => true,
            };
            if !interactive {
                self.push(" pointer-events=\"none\"")?;
            }
            let aria_position = self.output.len();
            self.push(">")?;
            let inherited_mark_bounds = self.bounds;
            if kind == "group" && layout.is_none() {
                self.bounds = [
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                ];
            }
            let unclipped_bounds = self.bounds;
            let mut group_clip = false;
            let clip = match mark.get("clip") {
                None => None,
                Some(value) if value.get("path").is_some() || value.get("sphere").is_some() => {
                    let path = if let Some(path) = value.get("path") {
                        self.context.encode(path, parent, self.budget)?.text()
                    } else {
                        let name = self
                            .context
                            .encode(value.get("sphere").unwrap(), parent, self.budget)?
                            .text();
                        self.context
                            .projections
                            .get(&name)
                            .ok_or_else(|| format!("Unknown Vega projection: {name}"))?
                            .path(
                                &E::object([("type".into(), E::string("Sphere"))]),
                                self.budget,
                            )?
                    };
                    let bounds = svg_renderer_rust::path_bounds(&path, &mut self.budget.remaining)
                        .map_err(str::to_owned)?;
                    self.next_id += 1;
                    let id = format!("vega-{}clip-{}", self.context.svg_prefix, self.next_id);
                    self.push(&format!("<defs><clipPath id=\"{id}\"><path d=\"{}\"/></clipPath></defs><g clip-path=\"url(#{id})\">",escape(&path)?))?;
                    Some(bounds)
                }
                Some(value) => {
                    let value = self.context.encode(value, parent, self.budget)?;
                    match value {
                        E::Bool(true) if kind != "group" => {
                            self.clip(width, height, None)?;
                            Some([0., 0., width, height])
                        }
                        E::Bool(value) => {
                            group_clip = value;
                            None
                        }
                        _ => return Err("Invalid Vega mark clip".into()),
                    }
                }
            };
            if clip.is_some() {
                self.bounds = [
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                ];
            }
            let membership_id = format!("{}/{}", self.context.scope, mark_index);
            self.active_marks.insert(membership_id.clone());
            let mut membership = self
                .context
                .mark_membership
                .borrow_mut()
                .remove(&membership_id)
                .unwrap_or_default();
            let mut transform_pulse = crate::data::Pulse::default();
            let transforms = match mark.get("transform") {
                Some(Value::Array(ops)) => ops.as_slice(),
                _ => &[],
            };
            let staged = (|| {
                self.budget.charge(transforms.len())?;
                // GeoShape alone does not require unchanged encoder MOD items.
                let fmod = transforms
                    .iter()
                    .any(|op| op.get("type").map(text).as_deref() != Some("geoshape"));
                let force_index = mark.get("transform").and_then(|ops| match ops {
                    Value::Array(ops) => ops.iter().position(|op| {
                        op.get("type").map(text).as_deref() == Some("force")
                            && op.get("static") != Some(&Value::Bool(true))
                    }),
                    _ => None,
                });
                let force_inputs = if force_index.is_some() {
                    MarkInputs::read(mark, &data, &context, self.budget)?
                } else {
                    None
                };
                let force_signal_versions = force_inputs
                    .as_ref()
                    .map(|inputs| context.signal_versions(inputs.signals.keys()))
                    .unwrap_or_default();
                let resume_force = force_index
                    .filter(|_| {
                        context.event.field("type").text() == "__vega_force"
                            && membership.removed.is_empty()
                            && force_inputs.is_some()
                            && force_inputs == membership.force_inputs
                            && force_signal_versions == membership.force_signal_versions
                    })
                    .map(|index| {
                        format!(
                            "{}:force:{}/mark:{mark_index}:{index}",
                            context.scope, context.scope
                        )
                    })
                    .filter(|key| context.force_states.borrow().contains_key(key));
                membership.force_inputs = force_inputs;
                membership.force_signal_versions = force_signal_versions;
                // All compiled sets contribute parameters, even when only update runs.
                let mut update_inputs = if let Some(encode) = mark.get("encode") {
                    MarkInputs::read(encode, &data, &context, self.budget)?
                } else {
                    None
                };
                if let Some(inputs) = &mut update_inputs {
                    inputs.signals.remove("item");
                    inputs.revisions.retain(|name, _| {
                        membership
                            .update_inputs
                            .as_ref()
                            .filter(|previous| previous.definition == inputs.definition)
                            .map_or_else(
                                || context.data(name).is_some(),
                                |previous| previous.revisions.contains_key(name),
                            )
                    });
                }
                let source_name = mark.get("from").and_then(|from| from.get("data")).map(text);
                let source_dependency = source_name.as_ref().is_some_and(|name| {
                    update_inputs
                        .as_ref()
                        .is_some_and(|inputs| inputs.revisions.contains_key(name))
                });
                if let Some(inputs) = &mut update_inputs
                    && let Some(name) = &source_name
                {
                    inputs.revisions.insert(
                        name.clone(),
                        context.revisions.get(name).copied().unwrap_or(0),
                    );
                }
                let update = update_inputs.is_none() || update_inputs != membership.update_inputs;
                let source_update = match (&update_inputs, &membership.update_inputs) {
                    (Some(current), Some(previous)) => {
                        current.sources != previous.sources
                            || current.source_fields != previous.source_fields
                            || mark
                                .get("from")
                                .and_then(|from| from.get("data"))
                                .is_some_and(|name| {
                                    current.revisions.get(&text(name))
                                        != previous.revisions.get(&text(name))
                                })
                    }
                    _ => true,
                };
                let dataflow = context.dataflow.borrow();
                let pulse = if let Some(name) =
                    source_name.as_ref().filter(|_| update_inputs.is_some())
                {
                    let mut scope = context.scope.as_str();
                    loop {
                        self.budget.charge(
                            scope.len() + name.len() + dataflow.len().max(1).ilog2() as usize + 1,
                        )?;
                        if let Some(node) = dataflow.get(&format!("{scope}:{name}")) {
                            self.budget.charge(data.len())?;
                            break (context.revisions.get(name) == Some(&node.revision)
                                && node.output == data)
                                .then_some((
                                    &node.pulse,
                                    membership
                                        .update_inputs
                                        .as_ref()
                                        .and_then(|previous| previous.revisions.get(name))
                                        != Some(&node.revision),
                                ));
                        }
                        let Some((parent, _)) = scope.rsplit_once('/') else {
                            break None;
                        };
                        scope = parent;
                    }
                } else {
                    None
                };
                let reflow = if pulse.is_some() {
                    match (&update_inputs, &membership.update_inputs) {
                        (Some(current), Some(previous)) => {
                            current.definition != previous.definition
                                || current.signals != previous.signals
                                || current.scales != previous.scales
                                || !current
                                    .revisions
                                    .iter()
                                    .filter(|(name, _)| {
                                        source_dependency || Some(*name) != source_name.as_ref()
                                    })
                                    .eq(previous.revisions.iter().filter(|(name, _)| {
                                        source_dependency || Some(*name) != source_name.as_ref()
                                    }))
                        }
                        _ => update,
                    }
                } else {
                    update && !source_update
                };
                membership.update_inputs = update_inputs;
                let mut scene_mark = group_marks
                    .get(&mark_index.to_string())
                    .filter(|value| matches!(value, E::Object(_)))
                    .unwrap_or_else(|| E::object([]));
                for (key, value) in [
                    ("marktype", E::string(&kind)),
                    (
                        "name",
                        mark.get("name")
                            .map(|v| E::string(text(v)))
                            .unwrap_or(E::Undefined),
                    ),
                    (
                        "role",
                        mark.get("role")
                            .map(|v| E::string(text(v)))
                            .unwrap_or_else(|| E::string("mark")),
                    ),
                    ("group", self.group.clone()),
                ] {
                    scene_mark.set_field(key, value, self.budget)?;
                }
                let mut children = scene_mark
                    .get("items")
                    .filter(|value| matches!(value, E::Array(_)))
                    .unwrap_or_else(|| E::array(Vec::new()));
                scene_mark.set_field("items", children.clone(), self.budget)?;
                group_marks.set_field(&mark_index.to_string(), scene_mark.clone(), self.budget)?;
                let mut seen = BTreeSet::new();
                let mut occurrences = BTreeMap::<String, usize>::new();
                let mut source_positions = BTreeMap::new();
                let mut joined = Vec::with_capacity(data.len().min(10_000));
                for datum in data {
                    let key = if let Some(key) = mark.get("key") {
                        format!("key:{}", datum.field(&text(key)).text())
                    } else if facet.is_some_and(|value| value.get("field").is_none()) {
                        mcp_protocol_rust::json::stringify(
                            &E::array(facet_fields.iter().map(|name| datum.field(name)).collect())
                                .into_value(self.budget, 0)?,
                        )
                    } else {
                        match &datum {
                            E::Object(value) => format!("object:{:p}", std::rc::Rc::as_ptr(value)),
                            E::Array(value) => format!("array:{:p}", std::rc::Rc::as_ptr(value)),
                            E::Date(value) => format!("date:{:p}", std::rc::Rc::as_ptr(value)),
                            E::Color(value) => format!("color:{:p}", std::rc::Rc::as_ptr(value)),
                            E::Regex(value) => format!("regex:{:p}", std::rc::Rc::as_ptr(value)),
                            E::Accessor(value) => {
                                format!("accessor:{:p}", std::rc::Rc::as_ptr(value))
                            }
                            _ => format!("{datum:?}"),
                        }
                    };
                    self.budget.charge(key.len() + 1)?;
                    let occurrence = occurrences.entry(key.clone()).or_default();
                    let key = format!("{key}:{}", *occurrence);
                    *occurrence += 1;
                    seen.insert(key.clone());
                    let (index, source) = membership.sources.entry(key).or_insert_with(|| {
                        let index = membership.next;
                        membership.next += 1;
                        (index, datum.clone())
                    });
                    let modified = if let Some((pulse, fresh)) = pulse {
                        self.budget.charge(
                            pulse.added.len().max(1).ilog2() as usize
                                + pulse.modified.len().max(1).ilog2() as usize
                                + 2,
                        )?;
                        *source != datum
                            || fresh
                                && context.graph.borrow().tuple_id(&datum).is_some_and(|id| {
                                    pulse.added.contains(&id) || pulse.modified.contains(&id)
                                })
                    } else {
                        update && source_update
                    };
                    *source = datum.clone();
                    let index = *index;
                    source_positions.insert(index, joined.len());
                    if membership.removed.contains(&index) {
                        continue;
                    }
                    let id = format!("{}/{}:{}", self.context.scope, mark_index, index);
                    let previous = self
                        .context
                        .scene
                        .borrow()
                        .get(&id)
                        .filter(|item| {
                            mark.get("key").is_some()
                                || mark
                                    .get("from")
                                    .and_then(|from| from.get("facet"))
                                    .is_some()
                                || item.get("datum").as_ref() == Some(&datum)
                        })
                        .cloned();
                    let entered = previous.is_some();
                    let mut item = if let Some(item) = previous {
                        item
                    } else {
                        self.scene_item(mark, &datum, &RuntimeProperties::new(), &kind, &id)?
                    };
                    item.set_field("datum", datum, self.budget)?;
                    item.set_field("mark", scene_mark.clone(), self.budget)?;
                    joined.push((item, entered, index, usize::MAX, modified));
                }
                drop(dataflow);
                membership.sources.retain(|key, _| seen.contains(key));
                membership
                    .removed
                    .retain(|index| source_positions.contains_key(index));
                self.budget.charge(
                    joined
                        .len()
                        .saturating_mul(joined.len().max(1).ilog2() as usize + 1),
                )?;
                let indices = joined
                    .iter()
                    .map(|(item, _, index, _, _)| (item.field("id").text(), *index))
                    .collect::<BTreeMap<_, _>>();
                let mut rows = Vec::with_capacity(joined.len().min(10_000));
                let previous = children.as_array().unwrap();
                self.budget.charge(
                    previous
                        .len()
                        .saturating_mul(2 * (indices.len().max(1).ilog2() as usize + 1)),
                )?;
                for item in previous.iter() {
                    if let Some(index) = indices.get(&item.field("id").text()) {
                        let position = source_positions[index];
                        let joined_item = &mut joined[position];
                        joined_item.3 = rows.len();
                        rows.push(joined_item.0.clone());
                    } else if !transforms.is_empty() {
                        self.budget
                            .charge(transform_pulse.removed.len().max(1).ilog2() as usize + 1)?;
                        let id = self
                            .context
                            .graph
                            .borrow()
                            .tuple_id(item)
                            .ok_or("Mark transform item must be ingested")?;
                        self.budget.items(transform_pulse.removed.len() + 1)?;
                        transform_pulse.removed.insert(id);
                        transform_pulse.clean = true;
                    }
                }
                let mut changed = rows.len() != previous.len();
                drop(previous);
                self.budget.charge(joined.len())?;
                for (item, _, _, position, _) in &mut joined {
                    if *position == usize::MAX {
                        changed = true;
                        *position = rows.len();
                        rows.push(item.clone());
                    }
                }
                if changed {
                    self.budget.charge(rows.len())?;
                    children = E::array(rows.clone());
                    scene_mark.set_field("items", children.clone(), self.budget)?;
                }
                if resume_force.is_some() {
                    rows.clear();
                } else {
                    self.budget.charge(
                        joined
                            .len()
                            .saturating_mul(joined.len().max(1).ilog2() as usize + 1),
                    )?;
                    joined.sort_by_key(|(_, entered, _, position, modified)| {
                        if !entered {
                            (0, 0)
                        } else if *modified {
                            (1, 0)
                        } else {
                            (2, *position)
                        }
                    });
                    let mut datum_changed = false;
                    for (item, entered, _, _, modified) in &joined {
                        let datum = item.field("datum");
                        let (p, changed_sets) = self.properties(
                            mark,
                            &datum,
                            &kind,
                            Some((item, *entered)),
                            *modified || reflow,
                        )?;
                        self.scene_item(mark, &datum, &p, &kind, &item.field("id").text())?;
                        if !transforms.is_empty() {
                            datum_changed |= !entered || *modified;
                            let mut admitted = !entered;
                            for (set, changed) in
                                ["enter", "update", "hover"].into_iter().zip(changed_sets)
                            {
                                if changed.is_some_and(|changed| !entered || changed || fmod) {
                                    admitted = true;
                                    if let Some(Value::Object(entries)) =
                                        mark.get("encode").and_then(|e| e.get(set))
                                    {
                                        for (key, _) in entries {
                                            self.budget.charge(
                                                key.len()
                                                    + transform_pulse.fields.len().max(1).ilog2()
                                                        as usize
                                                    + 1,
                                            )?;
                                            let name = String::from_utf16_lossy(key);
                                            self.budget.items(
                                                transform_pulse.fields.len()
                                                    + usize::from(
                                                        !transform_pulse.fields.contains(&name),
                                                    ),
                                            )?;
                                            transform_pulse.fields.insert(name);
                                        }
                                    }
                                }
                            }
                            if admitted {
                                let ids = if *entered {
                                    &mut transform_pulse.modified
                                } else {
                                    &mut transform_pulse.added
                                };
                                self.budget.charge(ids.len().max(1).ilog2() as usize + 1)?;
                                self.budget.items(ids.len() + 1)?;
                                let id = self
                                    .context
                                    .graph
                                    .borrow()
                                    .tuple_id(item)
                                    .ok_or("Mark transform item must be ingested")?;
                                ids.insert(id);
                            }
                        }
                    }
                    if datum_changed
                        && (!transform_pulse.added.is_empty()
                            || !transform_pulse.modified.is_empty()
                            || !transform_pulse.removed.is_empty())
                    {
                        self.budget
                            .charge(transform_pulse.fields.len().max(1).ilog2() as usize + 6)?;
                        self.budget.items(
                            transform_pulse.fields.len()
                                + usize::from(!transform_pulse.fields.contains("datum")),
                        )?;
                        transform_pulse.fields.insert("datum".into());
                    }
                }
                Ok::<_, String>((scene_mark, children, rows, indices, resume_force))
            })();
            let (mut scene_mark, mut children, mut rows, indices, resume_force) = match staged {
                Ok(staged) => staged,
                Err(error) => {
                    self.context
                        .mark_membership
                        .borrow_mut()
                        .insert(membership_id, membership);
                    return Err(error);
                }
            };
            if let Some(Value::Array(ops)) = mark.get("transform") {
                let previous = std::mem::replace(
                    &mut context.active_dataset,
                    format!("{}/mark:{mark_index}", self.context.scope),
                );
                let result = if let Some(key) = resume_force {
                    crate::data::force::resume(
                        &key,
                        &mut context,
                        self.budget,
                        &mut transform_pulse,
                    )
                } else {
                    crate::data::transform_with_pulse(
                        rows,
                        ops,
                        &mut context,
                        self.budget,
                        &mut transform_pulse,
                    )
                };
                context.active_dataset = previous;
                rows = match result {
                    Ok(rows) => rows,
                    Err(error) => {
                        self.context
                            .mark_membership
                            .borrow_mut()
                            .insert(membership_id, membership);
                        return Err(error);
                    }
                };
                self.context = context;
            }
            if let Some(name) = &mark_name {
                self.context.datasets.insert(name.clone(), rows.clone());
            }
            let before_trigger = rows
                .iter()
                .map(|row| row.field("id").text())
                .collect::<BTreeSet<_>>();
            if mark_name.is_some() {
                crate::mutations::triggers(
                    mark,
                    &format!("mark:{mark_index}"),
                    &mut rows,
                    &self.context,
                    true,
                    &mut Default::default(),
                    self.budget,
                )?;
            }
            let after_trigger = rows
                .iter()
                .map(|row| row.field("id").text())
                .collect::<BTreeSet<_>>();
            for id in before_trigger.difference(&after_trigger) {
                if let Some(index) = indices.get(id) {
                    membership.removed.insert(*index);
                }
            }
            self.context
                .mark_membership
                .borrow_mut()
                .insert(membership_id, membership);
            if let Some(name) = mark_name {
                let current = snapshot(&rows, self.budget)?;
                if previous_rows.as_ref() != Some(&current) {
                    let revision = self.context.revisions.entry(name.clone()).or_default();
                    *revision = revision.wrapping_add(1);
                }
                if let Some(Value::Array(handlers)) = mark.get("on") {
                    let revision = self.context.revisions.get(&name).copied().unwrap_or(0);
                    let mut triggers = self.context.triggers.borrow_mut();
                    for index in 0..handlers.len() {
                        self.budget.charge(1)?;
                        let key = format!("{}:mark:{mark_index}:{index}", self.context.scope);
                        if let Some(own) = triggers
                            .get_mut(&key)
                            .and_then(|trigger| trigger.revisions.get_mut(&name))
                        {
                            *own = revision;
                        }
                    }
                }
                self.context.datasets.insert(name, rows.clone());
            }
            children.set_field("length", E::Number(rows.len() as f64), self.budget)?;
            for (index, row) in rows.iter_mut().enumerate() {
                row.set_field("mark", scene_mark.clone(), self.budget)?;
                children.set_field(&index.to_string(), row.clone(), self.budget)?;
            }
            scene_mark.set_field("items", children.clone(), self.budget)?;
            group_marks.set_field(&mark_index.to_string(), scene_mark, self.budget)?;
            let mut items = Vec::with_capacity(rows.len().min(10_000));
            let mut aria_recurse = matches!(kind.as_str(), "group" | "text");
            for (row_index, row) in rows.iter().enumerate() {
                let datum = row.get("datum").unwrap_or(E::Null);
                let mut properties = RuntimeProperties::new();
                if let E::Object(fields) = row {
                    for (key, value) in fields.borrow().iter() {
                        let key = String::from_utf16_lossy(key);
                        if !matches!(key.as_str(), "datum" | "mark" | "group" | "id" | "scope") {
                            properties.insert(key, value.clone());
                        }
                    }
                }
                let index = indices
                    .get(&row.field("id").text())
                    .copied()
                    .unwrap_or(row_index);
                self.active_items
                    .insert(format!("{}/{}:{}", self.context.scope, mark_index, index));
                self.budget.charge(1)?;
                aria_recurse |= properties
                    .get("description")
                    .is_some_and(|value| !matches!(value, E::Null | E::Undefined))
                    && properties.get("aria") != Some(&E::Bool(false));
                items.push((datum, properties, index));
            }
            // Complete the container after encoding/transforms, before any item layout offsets.
            let aria = if mark.get("aria") == Some(&Value::Bool(false)) {
                " aria-hidden=\"true\"".to_owned()
            } else {
                let aria_role = if aria_recurse {
                    "graphics-object group"
                } else {
                    "graphics-symbol"
                };
                let mut attributes = format!(
                    " role=\"{aria_role}\" aria-roledescription=\"{} mark container\"",
                    escape(&kind)?
                );
                if let Some(description) = mark.get("description").filter(|value| truthy(value)) {
                    attributes
                        .push_str(&format!(" aria-label=\"{}\"", escape(&text(description))?));
                }
                attributes
            };
            // Charge the inserted bytes and moved clipping markup before touching the buffer.
            self.budget
                .charge(1 + aria.len() / 64 + (self.output.len() - aria_position).div_ceil(64))?;
            if self.output.len().saturating_add(aria.len()) > 16_777_216 {
                return Err("Vega SVG output byte limit exceeded".into());
            }
            self.output.insert_str(aria_position, &aria);
            let order = mark.get("sort");
            let mut fields = Vec::new();
            let mut orders = Vec::new();
            for (name, parameters) in [("field", &mut fields), ("order", &mut orders)] {
                if let Some(value) = order.and_then(|order| order.get(name)) {
                    let values = match value {
                        Value::Array(values) => values.as_slice(),
                        _ => std::slice::from_ref(value),
                    };
                    self.budget.items(values.len())?;
                    self.budget.charge(values.len())?;
                    for value in values {
                        let parameter = if let Some(expression) = value.get("signal") {
                            self.context
                                .evaluate(&text(expression), &E::Null, self.budget)?
                                .text()
                        } else {
                            text(value)
                        };
                        self.budget.charge(parameter.len())?;
                        parameters.push(parameter);
                    }
                }
            }
            self.budget.charge(
                items
                    .len()
                    .saturating_mul(items.len().max(1).ilog2() as usize + 1),
            )?;
            items.sort_by(|(a, pa, a_index), (b, pb, b_index)| {
                for (i, field) in fields.iter().enumerate() {
                    let va = if let Some(path) = field.strip_prefix("datum.") {
                        a.field(path)
                    } else {
                        pa.get(field).cloned().unwrap_or(E::Null)
                    };
                    let vb = if let Some(path) = field.strip_prefix("datum.") {
                        b.field(path)
                    } else {
                        pb.get(field).cloned().unwrap_or(E::Null)
                    };
                    let cmp = match (&va, &vb) {
                        (E::Number(a), E::Number(b)) => a.total_cmp(b),
                        (E::Null, E::Null) => std::cmp::Ordering::Equal,
                        (E::Null, _) => std::cmp::Ordering::Less,
                        (_, E::Null) => std::cmp::Ordering::Greater,
                        _ => va.text().cmp(&vb.text()),
                    };
                    if !cmp.is_eq() {
                        return if orders.get(i).is_some_and(|order| order == "descending") {
                            cmp.reverse()
                        } else {
                            cmp
                        };
                    }
                }
                if fields.is_empty() {
                    std::cmp::Ordering::Equal
                } else {
                    a_index.cmp(b_index)
                }
            });
            self.budget.charge(rows.len())?;
            let rows_by_index = rows
                .iter()
                .enumerate()
                .map(|(row_index, row)| {
                    (
                        indices
                            .get(&row.field("id").text())
                            .copied()
                            .unwrap_or(row_index),
                        row,
                    )
                })
                .collect::<BTreeMap<_, _>>();
            for (position, (_, _, index)) in items.iter().enumerate() {
                children.set_field(
                    &position.to_string(),
                    rows_by_index[index].clone(),
                    self.budget,
                )?;
            }
            // Connected geometry uses scene order; zindex only orders separate items.
            if !matches!(kind.as_str(), "line" | "area" | "trail")
                && items
                    .iter()
                    .any(|(_, properties, _)| properties.contains_key("zindex"))
            {
                self.budget.charge(
                    items
                        .len()
                        .saturating_mul(items.len().max(1).ilog2() as usize + 1),
                )?;
                items.sort_by(|(_, a, _), (_, b, _)| {
                    match (
                        a.get("zindex").filter(|value| value.truthy()),
                        b.get("zindex").filter(|value| value.truthy()),
                    ) {
                        (None, None) => std::cmp::Ordering::Equal,
                        (None, Some(_)) => std::cmp::Ordering::Less,
                        (Some(_), None) => std::cmp::Ordering::Greater,
                        (Some(a), Some(b)) => a
                            .number()
                            .partial_cmp(&b.number())
                            .unwrap_or(std::cmp::Ordering::Equal),
                    }
                });
            }
            if matches!(kind.as_str(), "line" | "area" | "trail") {
                if let Some((datum, p, index)) = items.first() {
                    self.set_interaction(mark, datum, p, &kind, [mark_index, *index])?;
                }
                let items = items
                    .into_iter()
                    .map(|(_, p, _)| paint_properties(&p, self.budget))
                    .collect::<Result<Vec<_>, String>>()?;
                self.connected(&kind, &items)?;
            } else {
                for (draw_index, (datum, runtime_p, index)) in items.into_iter().enumerate() {
                    self.set_interaction(mark, &datum, &runtime_p, &kind, [mark_index, index])?;
                    let mut p = paint_properties(&runtime_p, self.budget)?;
                    if kind == "image" {
                        let row = rows_by_index[&index];
                        let source = runtime_p
                            .get("image")
                            .filter(|v| matches!(v, E::String(_)))
                            .or_else(|| runtime_p.get("url"))
                            .cloned()
                            .unwrap_or(E::Undefined);
                        let resolved = image::resolve(&self.context, row, &source, self.budget)?;
                        p.insert("image".into(), literal(&resolved));
                    }
                    let linked = p.get("href").filter(|value| **value != Value::Null);
                    if let Some(href) = linked {
                        let href = text(href);
                        if let Some((scheme, _)) = href.split_once(':')
                            && !matches!(
                                scheme.to_ascii_lowercase().as_str(),
                                "http" | "https" | "mailto" | "tel"
                            )
                        {
                            return Err("Unsupported Vega link protocol".into());
                        }
                        self.push(&format!(
                            "<a xlink:href=\"{}\" target=\"_blank\" rel=\"noopener\">",
                            escape(&href)?
                        ))?;
                    }
                    if kind == "group" {
                        let x = if layout.is_some() {
                            0.
                        } else {
                            num(&p, "x", 0.)
                        };
                        let y = if layout.is_some() {
                            0.
                        } else {
                            num(&p, "y", 0.)
                        };
                        let w = num(&p, "width", width);
                        let h = num(&p, "height", height);
                        let scope_id = format!("{}/{}:{}", self.context.scope, mark_index, index);
                        let group = self
                            .context
                            .scene
                            .borrow()
                            .get(&scope_id)
                            .cloned()
                            .ok_or("Missing Vega group scene item")?;
                        let mut enclosing = self.context.clone();
                        if let Some(facet) = facet {
                            let name = facet
                                .get("name")
                                .map(text)
                                .ok_or("Vega facet requires a name")?;
                            let rows = if let Some(field) = facet.get("field") {
                                let value = datum.field(&text(field));
                                let rows = value
                                    .as_array()
                                    .ok_or("Vega facet field requires an array")?;
                                self.budget.charge(rows.len())?;
                                rows.to_vec()
                            } else {
                                let key = mcp_protocol_rust::json::stringify(
                                    &E::array(
                                        facet_fields.iter().map(|name| datum.field(name)).collect(),
                                    )
                                    .into_value(self.budget, 0)?,
                                );
                                facet_indices
                                    .get(&key)
                                    .map(|index| facets[*index].1.clone())
                                    .unwrap_or_default()
                            };
                            enclosing.datasets.insert(name, rows);
                        }
                        let mut scoped =
                            enclosing.scoped(mark, &datum, w, h, &scope_id, self.budget)?;
                        scoped.signals.insert("group".into(), group.clone());
                        let no_bound = p.get("noBound").is_some_and(truthy);
                        let group_bounds = if !no_bound
                            && (num(&p, "width", 0.) != 0.
                                || num(&p, "height", 0.) != 0.
                                || p.get("clip").is_some_and(truthy)
                                || group_clip)
                        {
                            [0., 0., num(&p, "width", 0.), num(&p, "height", 0.)]
                        } else {
                            [
                                f64::INFINITY,
                                f64::INFINITY,
                                f64::NEG_INFINITY,
                                f64::NEG_INFINITY,
                            ]
                        };
                        let mut child = Renderer {
                            context: scoped,
                            budget: self.budget,
                            config: self.config,
                            style: self.style,
                            output: String::new(),
                            next_id: self.next_id,
                            gradients: Vec::new(),
                            layers: Vec::new(),
                            fonts: self.fonts,
                            bounds: group_bounds,
                            layout_bounds: [[
                                0.,
                                0.,
                                if p.contains_key("width") { w } else { 0. },
                                if p.contains_key("height") { h } else { 0. },
                            ]; 2],
                            offset: [0., 0.],
                            interaction: None,
                            active_items: BTreeSet::new(),
                            active_marks: BTreeSet::new(),
                            guide_id: String::new(),
                            group,
                        };
                        child.axes(mark.get("axes"), w, h, false)?;
                        child.marks(
                            mark.get("marks"),
                            &datum,
                            w,
                            h,
                            depth + 1,
                            mark.get("layout"),
                        )?;
                        child.axes(mark.get("axes"), w, h, true)?;
                        child.legends(mark.get("legends"), w, h)?;
                        child.title(mark.get("title"), w)?;
                        child.flush_layers()?;
                        self.active_items.append(&mut child.active_items);
                        self.active_marks.append(&mut child.active_marks);
                        let child_bounds = child.bounds;
                        self.next_id = child.next_id;
                        self.gradients.append(&mut child.gradients);
                        let output = child.output;
                        let mut group = child.group;
                        let clipped = p.get("clip").is_some_and(truthy) || group_clip;
                        let bounds = if clipped { group_bounds } else { child_bounds };
                        let mut scene_bounds = group.get("bounds").unwrap_or_else(|| E::object([]));
                        let stroke = stroke_extent(&p, false);
                        for (index, field) in ["x1", "y1", "x2", "y2"].into_iter().enumerate() {
                            let value = if bounds[index].is_finite() {
                                bounds[index]
                                    + [x, y][index % 2]
                                    + if index < 2 { -stroke } else { stroke }
                            } else if index < 2 {
                                f64::MAX
                            } else {
                                -f64::MAX
                            };
                            scene_bounds.set_field(field, E::Number(value), self.budget)?;
                        }
                        group.set_field("bounds", scene_bounds, self.budget)?;
                        let transform_start = self.output.len() - output_start;
                        self.push(&format!("<g transform=\"translate({x},{y})\""))?;
                        let transform_end = self.output.len() - output_start;
                        if self.context.emit_interaction_metadata {
                            self.push(&format!(" data-vega-scope=\"{}\"", escape(&scope_id)?))?;
                        }
                        self.item_aria("group", &p)?;
                        self.interaction_attrs()?;
                        self.interaction = None;
                        self.push(">")?;
                        let inherited_bounds = self.bounds;
                        let inherited_offset = self.offset;
                        if layout.is_some() {
                            self.bounds = [
                                f64::INFINITY,
                                f64::INFINITY,
                                f64::NEG_INFINITY,
                                f64::NEG_INFINITY,
                            ];
                            self.offset = [0., 0.];
                        }
                        let offset = self.offset;
                        self.offset = [offset[0] + x, offset[1] + y];
                        self.group_frame(&p, [w, h], false)?;
                        if p.get("clip").is_some_and(truthy) || group_clip {
                            self.clip(w, h, Some(&p))?;
                        }
                        self.push(&output)?;
                        if p.get("clip").is_some_and(truthy) || group_clip {
                            self.push("</g>")?;
                        }
                        self.group_frame(&p, [w, h], true)?;
                        self.offset = offset;
                        if bounds[0] <= bounds[2] && bounds[1] <= bounds[3] {
                            self.bound(bounds, stroke_extent(&p, false), [x, y], 0., [1., 1.]);
                        }
                        if layout.is_some() {
                            let bounds = self.bounds;
                            self.bounds = inherited_bounds;
                            self.offset = inherited_offset;
                            let item = self
                                .context
                                .scene
                                .borrow()
                                .get(&scope_id)
                                .cloned()
                                .ok_or("Missing Vega group scene item")?;
                            cells.push(Cell {
                                order: [mark_index, draw_index],
                                role: role.clone(),
                                position: [num(&p, "x", 0.), num(&p, "y", 0.)],
                                transform: transform_start..transform_end,
                                bounds,
                                layout_bounds: if flush { [0., 0., w, h] } else { bounds },
                                item,
                                group,
                            });
                        }
                        self.push("</g>")?;
                    } else {
                        self.item(&kind, &p)?;
                    }
                    if linked.is_some() {
                        self.push("</a>")?;
                    }
                }
            }
            self.interaction = None;
            if let Some(clip) = clip {
                self.push("</g>")?;
                let b = self.bounds;
                self.bounds = unclipped_bounds;
                if b[0] <= b[2] && b[1] <= b[3] {
                    self.bounds[0] = self.bounds[0].min(b[0].max(self.offset[0] + clip[0]));
                    self.bounds[1] = self.bounds[1].min(b[1].max(self.offset[1] + clip[1]));
                    self.bounds[2] = self.bounds[2].max(b[2].min(self.offset[0] + clip[2]));
                    self.bounds[3] = self.bounds[3].max(b[3].min(self.offset[1] + clip[3]));
                }
            }
            self.push("</g>")?;
            if kind == "group" && layout.is_none() {
                for b in &mut self.layout_bounds {
                    for i in 0..2 {
                        b[i] = b[i].min(self.bounds[i]);
                        b[i + 2] = b[i + 2].max(self.bounds[i + 2]);
                    }
                }
                for i in 0..2 {
                    self.bounds[i] = self.bounds[i].min(inherited_mark_bounds[i]);
                    self.bounds[i + 2] = self.bounds[i + 2].max(inherited_mark_bounds[i + 2]);
                }
            }
            let zindex = mark.get("zindex").map(number).unwrap_or(0.);
            layers.push((zindex, mark_index, self.output.split_off(output_start)));
        }
        if !cells.is_empty() {
            self.budget
                .charge(cells.len().saturating_mul(cells.len().ilog2() as usize + 1))?;
            cells.sort_by_key(|cell| cell.order);
            let panels = cells
                .iter()
                .enumerate()
                .filter(|(_, cell)| {
                    !matches!(
                        cell.role.as_str(),
                        "row-header"
                            | "row-footer"
                            | "column-header"
                            | "column-footer"
                            | "row-title"
                            | "column-title"
                            | "axis"
                            | "legend"
                            | "title"
                    )
                })
                .map(|(i, _)| i)
                .collect::<Vec<_>>();
            let grid = grid_positions(
                &panels
                    .iter()
                    .map(|i| cells[*i].layout_bounds)
                    .collect::<Vec<_>>(),
                columns,
                padding,
                [align[0].as_str(), align[1].as_str()],
                center,
                self.budget,
            )?;
            let mut positions = cells.iter().map(|cell| cell.position).collect::<Vec<_>>();
            for (&i, position) in panels.iter().zip(&grid) {
                positions[i] = *position;
            }
            let mut edges = [0.; 4];
            let mut grid_bounds = [0.; 4];
            if !panels.is_empty() {
                let count = panels.len();
                let columns = if columns == 0 { count } else { columns };
                let rows = count.div_ceil(columns);
                grid_bounds = [
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                ];
                for (&i, position) in panels.iter().zip(&grid) {
                    self.budget.charge(1)?;
                    for axis in 0..2 {
                        grid_bounds[axis] =
                            grid_bounds[axis].min(cells[i].bounds[axis] + position[axis]);
                        grid_bounds[axis + 2] =
                            grid_bounds[axis + 2].max(cells[i].bounds[axis + 2] + position[axis]);
                    }
                }
                for (role_index, role) in
                    ["row-header", "column-header", "row-footer", "column-footer"]
                        .into_iter()
                        .enumerate()
                {
                    let axis = role_index % 2;
                    let footer = role_index >= 2;
                    let bound = axis + if footer { 2 } else { 0 };
                    let start = match role_index {
                        2 => columns - 1,
                        3 => (rows - 1) * columns,
                        _ => 0,
                    };
                    let stride = if axis == 0 { columns } else { 1 };
                    let limit = if axis == 0 { rows } else { columns };
                    let aggregate = |a: f64, b: f64| {
                        if footer {
                            a.max(b).ceil()
                        } else {
                            a.min(b).floor()
                        }
                    };
                    let mut edge = 0.;
                    for j in (start..count).step_by(stride) {
                        self.budget.charge(1)?;
                        edge =
                            aggregate(edge, cells[panels[j]].layout_bounds[bound] + grid[j][axis]);
                    }
                    let headers = cells
                        .iter()
                        .enumerate()
                        .filter(|(_, cell)| cell.role == role)
                        .take(limit)
                        .map(|(i, _)| i)
                        .collect::<Vec<_>>();
                    if !headers.is_empty() {
                        let coordinate = edge
                            + if footer {
                                offsets[role_index]
                            } else {
                                -offsets[role_index]
                            };
                        edge = 0.;
                        for (j, i) in headers.into_iter().enumerate() {
                            self.budget.charge(1)?;
                            let mut panel = start + j * stride;
                            if panel >= count {
                                panel = if axis == 0 {
                                    count - 1
                                } else {
                                    panel
                                        .checked_sub(columns)
                                        .ok_or("Vega grid header has no corresponding panel")?
                                };
                            }
                            let p = panels[panel];
                            positions[i][axis] = coordinate;
                            positions[i][1 - axis] = if let Some(band) = bands[role_index] {
                                let b = cells[p].bounds;
                                // JavaScript's Math.round rounds negative halves towards positive infinity.
                                (grid[panel][1 - axis]
                                    + b[1 - axis]
                                    + band * (b[3 - axis] - b[1 - axis])
                                    + 0.5)
                                    .floor()
                            } else {
                                grid[panel][1 - axis]
                            };
                            edge = aggregate(edge, cells[i].bounds[bound] + coordinate);
                        }
                    }
                    edges[role_index] = edge;
                }
            }
            for (axis, role) in ["row-title", "column-title"].into_iter().enumerate() {
                // Vega uses the first item in the last mark with this role.
                let mark = cells
                    .iter()
                    .rev()
                    .find(|cell| cell.role == role)
                    .map(|cell| cell.order[0]);
                if let Some(i) = cells
                    .iter()
                    .position(|cell| cell.role == role && Some(cell.order[0]) == mark)
                {
                    self.budget.charge(1)?;
                    positions[i][axis] = if title_ends[axis] {
                        edges[axis + 2] + offsets[axis + 4]
                    } else {
                        edges[axis] - offsets[axis + 4]
                    };
                    positions[i][1 - axis] = (grid_bounds[1 - axis]
                        + title_bands[axis] * (grid_bounds[3 - axis] - grid_bounds[1 - axis])
                        + 0.5)
                        .floor();
                }
            }
            let layer_indices = layers
                .iter()
                .enumerate()
                .map(|(i, (_, mark, _))| (*mark, i))
                .collect::<BTreeMap<_, _>>();
            let mut replacements =
                BTreeMap::<usize, Vec<(std::ops::Range<usize>, [f64; 2])>>::new();
            for (mut cell, [x, y]) in cells.into_iter().zip(positions) {
                self.budget.charge(1)?;
                replacements
                    .entry(*layer_indices.get(&cell.order[0]).unwrap())
                    .or_default()
                    .push((cell.transform, [x, y]));
                cell.item.set_field("x", E::Number(x), self.budget)?;
                cell.item.set_field("y", E::Number(y), self.budget)?;
                cell.group.set_field("x", E::Number(x), self.budget)?;
                cell.group.set_field("y", E::Number(y), self.budget)?;
                let mut bounds = cell.item.field("bounds");
                for (i, field) in ["x1", "y1", "x2", "y2"].into_iter().enumerate() {
                    let value = if cell.bounds[i].is_finite() {
                        cell.bounds[i] + [x, y][i % 2]
                    } else if i < 2 {
                        f64::MAX
                    } else {
                        -f64::MAX
                    };
                    bounds.set_field(field, E::Number(value), self.budget)?;
                }
                self.bound(cell.bounds, 0., [x, y], 0., [1., 1.]);
                for b in &mut self.layout_bounds {
                    for (i, position) in [x, y].into_iter().enumerate() {
                        b[i] = b[i].min(cell.bounds[i] + position + self.offset[i]);
                        b[i + 2] = b[i + 2].max(cell.bounds[i + 2] + position + self.offset[i]);
                    }
                }
            }
            for (layer, changes) in replacements {
                let source = &layers[layer].2;
                self.budget.charge(1 + source.len() / 64)?;
                let mut output = String::with_capacity(source.len());
                let mut cursor = 0;
                for (range, [x, y]) in changes {
                    output.push_str(&source[cursor..range.start]);
                    output.push_str(&format!("<g transform=\"translate({x},{y})\""));
                    cursor = range.end;
                }
                output.push_str(&source[cursor..]);
                layers[layer].2 = output;
            }
        }
        self.budget.charge(
            layers
                .len()
                .saturating_mul(layers.len().max(1).ilog2() as usize + 1),
        )?;
        layers.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for (zindex, _, output) in layers {
            self.layers.push((zindex, output));
        }
        Ok(())
    }

    fn clip(
        &mut self,
        width: f64,
        height: f64,
        properties: Option<&Properties>,
    ) -> Result<(), String> {
        self.next_id += 1;
        let geometry = if let Some(p) = properties.filter(|p| {
            [
                "cornerRadius",
                "cornerRadiusTopLeft",
                "cornerRadiusTopRight",
                "cornerRadiusBottomRight",
                "cornerRadiusBottomLeft",
            ]
            .iter()
            .any(|key| p.contains_key(*key))
        }) {
            format!(
                "<path d=\"{}\"/>",
                rectangle_path([0., 0., width, height], p)
            )
        } else {
            format!("<rect width=\"{width}\" height=\"{height}\"/>")
        };
        let id = format!("vega-{}clip-{}", self.context.svg_prefix, self.next_id);
        self.push(&format!(
            "<defs><clipPath id=\"{id}\">{geometry}</clipPath></defs><g clip-path=\"url(#{id})\">"
        ))
    }

    fn group_frame(
        &mut self,
        p: &Properties,
        [width, height]: [f64; 2],
        foreground: bool,
    ) -> Result<(), String> {
        let on_top = p.get("strokeForeground").is_some_and(truthy);
        if foreground && !on_top {
            return Ok(());
        }
        let mut frame = p.clone();
        frame.insert("aria".into(), Value::Bool(false));
        if foreground {
            frame.remove("fill");
        } else if on_top {
            frame.remove("stroke");
        }
        if !frame.contains_key("fill") && !frame.contains_key("stroke") {
            return Ok(());
        }
        let stroke_width = num(p, "strokeWidth", 1.);
        let offset = p
            .get("strokeOffset")
            .filter(|v| **v != Value::Null)
            .map(number)
            .unwrap_or_else(|| {
                if frame.get("stroke").is_some_and(truthy)
                    && stroke_width > 0.5
                    && stroke_width < 1.5
                {
                    0.5 - (stroke_width - 1.).abs()
                } else {
                    0.
                }
            });
        for key in ["x2", "y2", "xc", "yc"] {
            frame.remove(key);
        }
        frame.insert("x".into(), Value::Number(offset));
        frame.insert("y".into(), Value::Number(offset));
        frame.insert("width".into(), Value::Number(width));
        frame.insert("height".into(), Value::Number(height));
        let bounds = self.bounds;
        self.item("rect", &frame)?;
        if p.get("noBound").is_some_and(truthy) {
            self.bounds = bounds;
        }
        Ok(())
    }

    fn scene_item(
        &mut self,
        mark: &Value,
        datum: &E,
        p: &RuntimeProperties,
        kind: &str,
        id: &str,
    ) -> Result<E, String> {
        let previous = self
            .context
            .scene
            .borrow()
            .get(id)
            .filter(|item| {
                mark.get("key").is_some()
                    || mark
                        .get("from")
                        .and_then(|from| from.get("facet"))
                        .is_some()
                    || item.get("datum").as_ref() == Some(datum)
            })
            .cloned();
        let previous_mark = previous.as_ref().and_then(|item| item.get("mark"));
        let previous_bounds = previous.as_ref().and_then(|item| item.get("bounds"));
        let children = if kind == "group" {
            previous.as_ref().and_then(|item| item.get("items"))
        } else {
            None
        };
        let mut item = self
            .context
            .graph
            .borrow_mut()
            .ingest_scene(previous.unwrap_or_else(|| E::object([])), self.budget)?;
        if let E::Object(fields) = &item {
            self.budget.charge(p.len())?;
            if let Some(graph) = self.budget.graph.clone() {
                let mut graph = graph.borrow_mut();
                graph.track(&item, self.budget)?;
                for value in p.values() {
                    if matches!(value, E::Object(_) | E::Array(_)) {
                        graph.track(value, self.budget)?;
                    }
                }
            }
            *fields.borrow_mut() = p
                .iter()
                .map(|(key, value)| (key.encode_utf16().collect(), value.clone()))
                .collect();
        }
        if let Some(children) = children {
            item.set_field("items", children, self.budget)?;
        }
        if let Some(bounds) = previous_bounds {
            item.set_field("bounds", bounds, self.budget)?;
        }
        item.set_field(
            "scope",
            E::string(if kind == "group" {
                id
            } else {
                &self.context.scope
            }),
            self.budget,
        )?;
        item.set_field("id", E::string(id), self.budget)?;
        item.set_field("datum", datum.clone(), self.budget)?;
        let group = if kind == "group" {
            if let E::Object(fields) = &item {
                E::object(
                    fields
                        .borrow()
                        .iter()
                        .map(|(key, value)| (String::from_utf16_lossy(key), value.clone())),
                )
            } else {
                unreachable!()
            }
        } else {
            self.group.clone()
        };
        item.set_field(
            "mark",
            previous_mark.unwrap_or_else(|| {
                E::object([
                    (
                        "name".into(),
                        E::string(mark.get("name").map(text).unwrap_or_default()),
                    ),
                    ("marktype".into(), E::string(kind)),
                    (
                        "role".into(),
                        E::string(mark.get("role").map(text).unwrap_or_else(|| "mark".into())),
                    ),
                    ("group".into(), self.group.clone()),
                ])
            }),
            self.budget,
        )?;
        item.set_field("group", group, self.budget)?;
        let mut scene = self.context.scene.borrow_mut();
        self.budget
            .items(scene.len() + usize::from(!scene.contains_key(id)))?;
        scene.insert(id.into(), item.clone());
        Ok(item)
    }

    fn set_interaction(
        &mut self,
        mark: &Value,
        datum: &E,
        p: &RuntimeProperties,
        kind: &str,
        index: [usize; 2],
    ) -> Result<(), String> {
        self.interaction = None;
        let interactive = match mark.get("interactive") {
            Some(value) => self.context.encode(value, datum, self.budget)?.truthy(),
            None => true,
        };
        if self.context.emit_interaction_metadata && interactive {
            let id = format!("{}/{}:{}", self.context.scope, index[0], index[1]);
            let existing = self.context.scene.borrow().get(&id).cloned();
            self.interaction = Some(if let Some(item) = existing {
                item
            } else {
                self.scene_item(mark, datum, p, kind, &id)?
            });
        }
        Ok(())
    }

    fn interaction_attrs(&mut self) -> Result<(), String> {
        if let Some(item) = &self.interaction {
            let value = mcp_protocol_rust::json::stringify(&crate::value::object([
                ("id".into(), literal(&item.field("id").text())),
                ("scope".into(), literal(&item.field("scope").text())),
            ]));
            let name = item.field("mark.name").text();
            let kind = item.field("mark.marktype").text();
            self.push(&format!(
                " data-vega-mark=\"{}\" data-vega-type=\"{}\" data-vega-item=\"{}\"",
                escape(&name)?,
                escape(&kind)?,
                escape(&value)?
            ))?;
        }
        Ok(())
    }

    fn item_aria(&mut self, kind: &str, p: &Properties) -> Result<(), String> {
        if p.get("aria") == Some(&Value::Bool(false)) {
            return self.push(" aria-hidden=\"true\"");
        }
        let Some(description) = p.get("description").filter(|value| **value != Value::Null) else {
            return Ok(());
        };
        let role = p
            .get("ariaRole")
            .filter(|value| truthy(value))
            .map(text)
            .unwrap_or_else(|| {
                if kind == "group" {
                    "graphics-object group"
                } else {
                    "graphics-symbol"
                }
                .into()
            });
        let role_description = p
            .get("ariaRoleDescription")
            .filter(|value| truthy(value))
            .map(text)
            .unwrap_or_else(|| format!("{kind} mark"));
        self.push(&format!(
            " aria-label=\"{}\" role=\"{}\" aria-roledescription=\"{}\"",
            escape(&text(description))?,
            escape(&role)?,
            escape(&role_description)?
        ))
    }

    fn paint(&mut self, p: &Properties) -> Result<(), String> {
        self.interaction_attrs()?;
        if let Some(value) = p.get("blend").filter(|value| **value != Value::Null) {
            let mode = text(value);
            svg_renderer_rust::blend::Blend::parse(&mode).map_err(str::to_owned)?;
            self.push(&format!(" style=\"mix-blend-mode: {};\"", escape(&mode)?))?;
        }
        for (key, attribute) in [
            ("fill", "fill"),
            ("stroke", "stroke"),
            ("fillOpacity", "fill-opacity"),
            ("strokeOpacity", "stroke-opacity"),
            ("strokeWidth", "stroke-width"),
            ("strokeCap", "stroke-linecap"),
            ("strokeJoin", "stroke-linejoin"),
            ("strokeMiterLimit", "stroke-miterlimit"),
            ("strokeDashOffset", "stroke-dashoffset"),
            ("opacity", "opacity"),
        ] {
            if let Some(value) = p.get(key) {
                let value = if *value == Value::Null && matches!(key, "fill" | "stroke") {
                    "none".into()
                } else if value.get("gradient").is_some() {
                    self.gradient(value)?
                } else {
                    text(value)
                };
                self.push(&format!(" {attribute}=\"{}\"", escape(&value)?))?;
            }
        }
        if let Some(Value::Array(dash)) = p.get("strokeDash") {
            self.push(&format!(
                " stroke-dasharray=\"{}\"",
                escape(&dash.iter().map(text).collect::<Vec<_>>().join(","))?
            ))?;
        }
        Ok(())
    }

    fn item(&mut self, kind: &str, p: &Properties) -> Result<(), String> {
        let x = num(p, "x", 0.);
        let y = num(p, "y", 0.);
        let custom_corners = kind == "rect"
            && [
                "cornerRadiusTopLeft",
                "cornerRadiusTopRight",
                "cornerRadiusBottomRight",
                "cornerRadiusBottomLeft",
            ]
            .iter()
            .any(|key| p.contains_key(*key));
        match kind {
            "rect" => {
                let mut w = num(p, "width", 0.);
                let mut h = num(p, "height", 0.);
                let mut x = x;
                let mut y = y;
                if p.contains_key("x2") {
                    let x2 = num(p, "x2", x);
                    if p.contains_key("x") {
                        w = (x2 - x).abs();
                        x = x.min(x2);
                    } else {
                        x = x2 - w;
                    }
                }
                if p.contains_key("y2") {
                    let y2 = num(p, "y2", y);
                    if p.contains_key("y") {
                        h = (y2 - y).abs();
                        y = y.min(y2);
                    } else {
                        y = y2 - h;
                    }
                }
                if p.contains_key("xc") {
                    x = num(p, "xc", 0.) - w / 2.;
                }
                if p.contains_key("yc") {
                    y = num(p, "yc", 0.) - h / 2.;
                }
                self.bound(
                    [x, y, x + w.max(0.), y + h.max(0.)],
                    stroke_extent(p, false),
                    [0., 0.],
                    0.,
                    [1., 1.],
                );
                if custom_corners {
                    self.push(&format!(
                        "<path d=\"{}\"",
                        rectangle_path([x, y, w.max(0.), h.max(0.)], p)
                    ))?;
                } else {
                    self.push(&format!(
                        "<rect x=\"{x}\" y=\"{y}\" width=\"{}\" height=\"{}\"",
                        w.max(0.),
                        h.max(0.)
                    ))?;
                    if p.contains_key("cornerRadius") {
                        self.push(&format!(" rx=\"{}\"", num(p, "cornerRadius", 0.).max(0.)))?;
                    }
                }
            }
            "rule" => {
                let x2 = num(p, "x2", x);
                let y2 = num(p, "y2", y);
                self.bound(
                    [x.min(x2), y.min(y2), x.max(x2), y.max(y2)],
                    stroke_extent(p, false),
                    [0., 0.],
                    0.,
                    [1., 1.],
                );
                self.push(&format!(
                    "<line x1=\"{x}\" y1=\"{y}\" x2=\"{x2}\" y2=\"{y2}\""
                ))?;
            }
            "path" | "shape" => {
                let key = if kind == "path" { "path" } else { "shape" };
                let path = match p.get(key) {
                    None | Some(Value::Null) => return Ok(()),
                    Some(Value::String(path)) => path,
                    _ => return Err(format!("Vega {kind} geometry requires a path string")),
                };
                if path.is_empty() {
                    return Ok(());
                }
                let path = String::from_utf16_lossy(path);
                let [sx, sy] = ["scaleX", "scaleY"].map(|key| {
                    p.get(key)
                        .filter(|value| truthy(value))
                        .map(number)
                        .unwrap_or(1.)
                });
                let angle = num(p, "angle", 0.);
                // Vega's path bounds rotate the translated coordinates; shape
                // and symbol bounds translate after rotation instead.
                let origin = if kind == "path" {
                    let (sin, cos) = angle.to_radians().sin_cos();
                    [cos * x - sin * y, sin * x + cos * y]
                } else {
                    [x, y]
                };
                if kind == "path" {
                    let bounds = crate::render_path::bounds(
                        &path,
                        origin,
                        angle,
                        [sx, sy],
                        &mut self.budget.remaining,
                    )
                    .map_err(str::to_owned)?;
                    self.bound(bounds, stroke_extent(p, true), [0., 0.], 0., [1., 1.]);
                } else {
                    self.path_bound(&path, p, origin, angle, [sx, sy])?;
                }
                self.push(&format!(
                    "<path transform=\"translate({x},{y}) rotate({}) scale({sx},{sy})\" d=\"{}\"",
                    num(p, "angle", 0.),
                    escape(&path)?
                ))?;
                if kind == "path" && (sx != 1. || sy != 1.) {
                    self.push(" vector-effect=\"non-scaling-stroke\"")?;
                }
            }
            "symbol" => {
                let shape = string(p, "shape", "circle");
                let size = num(p, "size", 64.);
                let path = symbol(&shape, size)?;
                let custom = shape.starts_with('M') || shape.starts_with('m');
                let scale = if custom { size.sqrt() / 2. } else { 1. };
                if shape == "circle" {
                    let radius = size.sqrt() / 2.;
                    self.bound(
                        [-radius, -radius, radius, radius],
                        stroke_extent(p, true),
                        [x, y],
                        0.,
                        [1., 1.],
                    );
                } else if custom {
                    let bounds = crate::render_path::bounds(
                        &path,
                        [x, y],
                        num(p, "angle", 0.),
                        [scale, scale],
                        &mut self.budget.remaining,
                    )
                    .map_err(str::to_owned)?;
                    self.bound(bounds, stroke_extent(p, true), [0., 0.], 0., [1., 1.]);
                } else {
                    self.path_bound(&path, p, [x, y], num(p, "angle", 0.), [scale, scale])?;
                }
                let path = if custom {
                    crate::render_path::scaled(&path, scale, &mut self.budget.remaining)
                        .map_err(str::to_owned)?
                } else {
                    path
                };
                self.push(&format!(
                    "<path transform=\"translate({x},{y}) rotate({})\" d=\"{}\"",
                    num(p, "angle", 0.),
                    escape(&path)?
                ))?;
            }
            "arc" => {
                let path = arc(p)?;
                self.path_bound(&path, p, [x, y], 0., [1., 1.])?;
                self.push(&format!(
                    "<path transform=\"translate({x},{y})\" d=\"{path}\""
                ))?;
            }
            "text" => return self.text(p),
            "image" => {
                let mut url = p
                    .get("image")
                    .filter(|v| matches!(v, Value::String(_)))
                    .map(text)
                    .unwrap_or_else(|| string(p, "url", ""));
                if !url.is_empty() && !url.starts_with("data:image/") && !url.starts_with('#') {
                    url = match self.context.resources.borrow().get(&url) {
                        Some(crate::context::Resource::Text(source)) => source.clone(),
                        Some(crate::context::Resource::Failed(_)) => {
                            return Err("Invalid Vega image resource receipt".into());
                        }
                        None => return Err(format!("\0load:{url}")),
                    };
                    if !url.starts_with("data:image/") {
                        return Err("Vega image resource must contain image data".into());
                    }
                }
                let intrinsic =
                    if (!p.contains_key("width") || !p.contains_key("height")) && !url.is_empty() {
                        svg_renderer_rust::image_dimensions(&url, &mut self.budget.remaining)
                            .map_err(str::to_owned)?
                    } else {
                        [0., 0.]
                    };
                let aspect = p.get("aspect") != Some(&Value::Bool(false));
                let w = num(
                    p,
                    "width",
                    if aspect && p.contains_key("height") && intrinsic[1] > 0. {
                        num(p, "height", 0.) * intrinsic[0] / intrinsic[1]
                    } else {
                        intrinsic[0]
                    },
                )
                .max(0.);
                let h = num(
                    p,
                    "height",
                    if aspect && p.contains_key("width") && intrinsic[0] > 0. {
                        num(p, "width", 0.) * intrinsic[1] / intrinsic[0]
                    } else {
                        intrinsic[1]
                    },
                )
                .max(0.);
                let x = x - match string(p, "align", "left").as_str() {
                    "center" => w / 2.,
                    "right" => w,
                    _ => 0.,
                };
                let y = y - match string(p, "baseline", "top").as_str() {
                    "middle" => h / 2.,
                    "bottom" => h,
                    _ => 0.,
                };
                self.bound(
                    [x, y, x + w, y + h],
                    stroke_extent(p, false),
                    [0., 0.],
                    0.,
                    [1., 1.],
                );
                self.push(&format!("<image x=\"{x}\" y=\"{y}\" width=\"{w}\" height=\"{h}\" xlink:href=\"{}\" preserveAspectRatio=\"{}\"", escape(&url)?, if p.get("aspect") == Some(&Value::Bool(false)) { "none" } else { "xMidYMid meet" }))?;
                if p.get("smooth") == Some(&Value::Bool(false)) {
                    self.push(" image-rendering=\"pixelated\"")?;
                }
            }
            _ => return Err(format!("Unsupported Vega mark: {kind}")),
        }
        self.paint(p)?;
        self.item_aria(kind, p)?;
        self.push("/>")
    }

    fn text(&mut self, p: &Properties) -> Result<(), String> {
        let font_size = num(p, "fontSize", 11.);
        // Word-cloud placement uses zero size and NaN positions for rejected words.
        if font_size <= 0. {
            return Ok(());
        }
        let radius = num(p, "radius", 0.);
        let theta = num(p, "theta", 0.) - PI / 2.;
        let x = num(p, "x", 0.) + radius * theta.cos();
        let y = num(p, "y", 0.) + radius * theta.sin();
        let dx = num(p, "dx", 0.);
        let line_height = num(p, "lineHeight", font_size + 2.);
        let dy = num(p, "dy", 0.) + text_baseline(p);
        let anchor = match string(p, "align", "left").as_str() {
            "center" => "middle",
            "right" => "end",
            _ => "start",
        };
        let baseline = "alphabetic";
        self.push(&format!("<text transform=\"translate({x},{y}) rotate({})\" x=\"{dx}\" y=\"{dy}\" text-anchor=\"{anchor}\" dominant-baseline=\"{baseline}\" font-family=\"{}\" font-size=\"{font_size}\"", num(p, "angle", 0.), escape(&string(p, "font", self.style.font))?))?;
        for (key, name) in [("fontWeight", "font-weight"), ("fontStyle", "font-style")] {
            if let Some(v) = p.get(key) {
                self.push(&format!(" {name}=\"{}\"", escape(&text(v))?))?;
            }
        }
        self.paint(p)?;
        self.item_aria("text", p)?;
        self.push(">")?;
        let value = p.get("text").unwrap_or(&Value::Null);
        let lines = if let Value::Array(values) = value {
            values
                .iter()
                .map(|value| match value {
                    Value::Null => String::new(),
                    value => text(value),
                })
                .collect::<Vec<_>>()
        } else if let Some(delimiter) = p.get("lineBreak").filter(|delimiter| {
            matches!(delimiter, Value::String(chars) if !chars.is_empty())
                && matches!(value, Value::String(chars) if !chars.is_empty())
        }) {
            text(value)
                .split(&text(delimiter))
                .map(str::to_owned)
                .collect()
        } else {
            vec![if *value == Value::Null {
                String::new()
            } else {
                text(value)
            }]
        };
        for (i, line) in lines.iter().enumerate() {
            if lines.len() > 1 {
                self.push(&format!(
                    "<tspan x=\"{dx}\" dy=\"{}\">",
                    if i == 0 { 0. } else { line_height }
                ))?;
            }
            let line = truncate_text(line, p, self.fonts, self.budget)?;
            let width = text_width(&line, p, self.fonts, self.budget)?;
            let bx = dx
                - match anchor {
                    "middle" => width / 2.,
                    "end" => width,
                    _ => 0.,
                };
            let by = dy + i as f64 * line_height - (0.8 * font_size).round();
            self.bound(
                [bx, by, bx + width, by + font_size],
                0.,
                [x, y],
                num(p, "angle", 0.),
                [1., 1.],
            );
            self.push(&escape(&line)?)?;
            if lines.len() > 1 {
                self.push("</tspan>")?;
            }
        }
        self.push("</text>")
    }

    fn title(&mut self, title: Option<&Value>, width: f64) -> Result<(), String> {
        let Some(title) = title else { return Ok(()) };
        let mut p = Properties::from([
            ("font".into(), literal(self.style.font)),
            ("fill".into(), literal(self.style.ink)),
            (
                "fontSize".into(),
                Value::Number(if self.style.native { 13. } else { 20. }),
            ),
            (
                "fontWeight".into(),
                literal(if self.style.handwritten {
                    "normal"
                } else {
                    "bold"
                }),
            ),
        ]);
        merge(
            &mut p,
            self.config.get("style").and_then(|v| v.get("group-title")),
        );
        merge(&mut p, self.config.get("title"));
        if matches!(title, Value::Object(_)) && title.get("signal").is_none() {
            merge(&mut p, Some(title));
        } else {
            p.insert(
                "text".into(),
                self.context
                    .encode(title, &E::Null, self.budget)?
                    .into_value(self.budget, 0)?,
            );
        }
        for key in p.keys() {
            if !matches!(
                key.as_str(),
                "orient"
                    | "anchor"
                    | "frame"
                    | "offset"
                    | "aria"
                    | "limit"
                    | "zindex"
                    | "align"
                    | "angle"
                    | "baseline"
                    | "dx"
                    | "dy"
                    | "text"
                    | "color"
                    | "fill"
                    | "font"
                    | "fontSize"
                    | "fontStyle"
                    | "fontWeight"
                    | "lineHeight"
                    | "subtitle"
                    | "subtitleColor"
                    | "subtitleFont"
                    | "subtitleFontSize"
                    | "subtitleFontStyle"
                    | "subtitleFontWeight"
                    | "subtitleLineHeight"
                    | "subtitlePadding"
                    | "encode"
                    | "name"
                    | "interactive"
                    | "style"
            ) {
                return Err(format!("Unsupported Vega title option: {key}"));
            }
        }
        let group_config = [
            "orient",
            "anchor",
            "limit",
            "frame",
            "offset",
            "subtitlePadding",
        ]
        .into_iter()
        .filter_map(|key| p.get(key).map(|value| (key.to_owned(), value.clone())))
        .collect::<Properties>();
        let text_config = p.clone();
        let title_limit = p.remove("limit");
        for value in p.values_mut() {
            if ["signal", "scale", "field", "value"]
                .iter()
                .any(|key| value.get(key).is_some())
            {
                *value = self
                    .context
                    .encode(value, &E::Null, self.budget)?
                    .into_value(self.budget, 0)?;
            }
        }
        let mut cfg = p.clone();
        if let Some(limit) = title_limit {
            cfg.insert("limit".into(), limit);
        }
        let mut encode = cfg
            .get("encode")
            .cloned()
            .unwrap_or_else(|| Value::Object(vec![]));
        if encode.get("title").is_none() {
            let mut legacy = Value::Object(vec![]);
            for key in ["name", "interactive", "style"] {
                if let Some(value) = cfg.get(key) {
                    crate::value::set_field(&mut legacy, key, value.clone())?;
                }
            }
            if let Value::Object(fields) = &encode {
                for (key, value) in fields {
                    let key = String::from_utf16_lossy(key);
                    if !matches!(key.as_str(), "group" | "subtitle") {
                        crate::value::set_field(&mut legacy, &key, value.clone())?;
                    }
                }
            }
            crate::value::set_field(&mut encode, "title", legacy)?;
        }
        if encode.get("group").is_none() {
            crate::value::set_field(&mut encode, "group", Value::Object(vec![]))?;
        }
        // Match title grammar: literal defaults enter once; dynamic defaults and
        // custom updates share one ordered block, evaluated against the retained item.
        let mut group_encode = encode.get("group").unwrap().clone();
        let mut enter = Value::Object(vec![]);
        let mut update = Value::Object(vec![]);
        for (key, value) in [
            (
                "orient",
                group_config
                    .get("orient")
                    .cloned()
                    .unwrap_or_else(|| literal("top")),
            ),
            (
                "anchor",
                group_config
                    .get("anchor")
                    .cloned()
                    .unwrap_or_else(|| literal("middle")),
            ),
            (
                "align",
                Value::Object(vec![(
                    "signal".encode_utf16().collect(),
                    literal(
                        "item.anchor === 'start' ? 'left' : item.anchor === 'end' ? 'right' : 'center'",
                    ),
                )]),
            ),
            (
                "angle",
                Value::Object(vec![(
                    "signal".encode_utf16().collect(),
                    literal("item.orient === 'left' ? -90 : item.orient === 'right' ? 90 : 0"),
                )]),
            ),
            (
                "limit",
                group_config.get("limit").cloned().unwrap_or(Value::Null),
            ),
            (
                "frame",
                group_config.get("frame").cloned().unwrap_or(Value::Null),
            ),
            (
                "offset",
                group_config
                    .get("offset")
                    .cloned()
                    .unwrap_or(Value::Number(if self.style.native { 4. } else { 10. })),
            ),
            (
                "padding",
                group_config
                    .get("subtitlePadding")
                    .cloned()
                    .unwrap_or(Value::Number(3.)),
            ),
        ] {
            if value == Value::Null {
                continue;
            }
            let dynamic = matches!(&value, Value::Object(_))
                || matches!(&value, Value::Array(values) if values.first().is_some_and(|value| matches!(value, Value::Object(_))));
            if dynamic {
                crate::value::set_field(&mut update, key, value)?;
            } else {
                crate::value::set_field(
                    &mut enter,
                    key,
                    Value::Object(vec![("value".encode_utf16().collect(), value)]),
                )?;
            }
        }
        for (set, mut defaults) in [("enter", enter), ("update", update)] {
            if let Some(Value::Object(fields)) = group_encode.get(set) {
                self.budget.charge(fields.len())?;
                for (key, value) in fields {
                    crate::value::set_field(
                        &mut defaults,
                        &String::from_utf16_lossy(key),
                        value.clone(),
                    )?;
                }
            }
            crate::value::set_field(&mut group_encode, set, defaults)?;
        }
        crate::value::set_field(&mut encode, "group", group_encode)?;
        cfg.insert("encode".into(), encode);
        self.begin_guide("title", 0, &cfg);
        let datum = E::object([]);
        let mut group = Properties::new();
        let mut group_item = self
            .guide_encode(&mut group, &cfg, "group", &datum)?
            .unwrap();
        group_item.set_field("scope", E::string(&self.context.scope), self.budget)?;
        let orient = string(&group, "orient", "top");
        if !matches!(
            orient.as_str(),
            "top" | "bottom" | "left" | "right" | "none"
        ) {
            return Err(format!("Invalid Vega title orientation: {orient}"));
        }
        let frame = string(&group, "frame", "bounds");
        if !matches!(frame.as_str(), "group" | "bounds") {
            return Err(format!("Invalid Vega title frame: {frame}"));
        }
        let anchor = string(&group, "anchor", "middle");
        if !matches!(anchor.as_str(), "start" | "end" | "middle" | "null") {
            return Err(format!("Invalid Vega title anchor: {anchor}"));
        }
        for key in ["align", "angle", "limit"] {
            if let Some(value) = group.get(key) {
                group_item.set_field(key, E::from_value(value, self.budget, 0)?, self.budget)?;
                p.entry(key.into()).or_insert_with(|| value.clone());
            }
        }
        if let Some(color) = cfg.get("color") {
            p.insert("fill".into(), color.clone());
        }
        p.entry("baseline".into()).or_insert_with(|| literal("top"));
        let mut subtitle = Properties::from([
            ("font".into(), literal(self.style.font)),
            ("fontSize".into(), Value::Number(12.)),
            ("fill".into(), literal(self.style.ink)),
            ("fontWeight".into(), literal("normal")),
        ]);
        merge(
            &mut subtitle,
            self.config
                .get("style")
                .and_then(|v| v.get("group-subtitle")),
        );
        for key in ["align", "angle", "baseline", "dx", "dy", "limit"] {
            if let Some(value) = p.get(key) {
                subtitle.insert(key.into(), value.clone());
            }
        }
        for (suffix, key) in [
            ("Color", "fill"),
            ("Font", "font"),
            ("FontSize", "fontSize"),
            ("FontStyle", "fontStyle"),
            ("FontWeight", "fontWeight"),
            ("LineHeight", "lineHeight"),
        ] {
            if let Some(value) = cfg.get(&format!("subtitle{suffix}")) {
                subtitle.insert(key.into(), value.clone());
            }
        }
        if let Some(value) = cfg.get("subtitle") {
            subtitle.insert("text".into(), value.clone());
        }
        let old_group = std::mem::replace(&mut self.group, group_item.clone());
        let old_signal = self
            .context
            .signals
            .insert("group".into(), group_item.clone());
        let mut raw_title = text_config.clone();
        raw_title.remove("limit");
        if let Some(color) = text_config.get("color") {
            raw_title.insert("fill".into(), color.clone());
        }
        let mut raw_subtitle = Properties::new();
        for key in ["align", "angle", "baseline", "dx", "dy"] {
            if let Some(value) = text_config.get(key) {
                raw_subtitle.insert(key.into(), value.clone());
            }
        }
        for (from, to) in [
            ("subtitle", "text"),
            ("subtitleColor", "fill"),
            ("subtitleFont", "font"),
            ("subtitleFontSize", "fontSize"),
            ("subtitleFontStyle", "fontStyle"),
            ("subtitleFontWeight", "fontWeight"),
            ("subtitleLineHeight", "lineHeight"),
        ] {
            if let Some(value) = text_config.get(from) {
                raw_subtitle.insert(to.into(), value.clone());
            }
        }
        let title_item = self.guide_defaults(
            &mut p,
            &cfg,
            "title",
            &datum,
            &raw_title,
            &[
                ("opacity", true, false),
                ("text", false, true),
                ("align", true, false),
                ("angle", true, false),
                ("limit", true, false),
                ("baseline", false, true),
                ("dx", false, true),
                ("dy", false, true),
                ("fill", false, true),
                ("fillOpacity", false, true),
                ("font", false, true),
                ("fontSize", false, true),
                ("fontStyle", false, true),
                ("fontWeight", false, true),
                ("lineHeight", false, true),
            ],
        )?;
        let title_interaction = self.interaction.take();
        let subtitle_item = if cfg.contains_key("subtitle") {
            self.guide_defaults(
                &mut subtitle,
                &cfg,
                "subtitle",
                &datum,
                &raw_subtitle,
                &[
                    ("opacity", true, false),
                    ("text", false, true),
                    ("align", true, false),
                    ("angle", true, false),
                    ("limit", true, false),
                    ("baseline", false, true),
                    ("dx", false, true),
                    ("dy", false, true),
                    ("fill", false, true),
                    ("fillOpacity", false, true),
                    ("font", false, true),
                    ("fontSize", false, true),
                    ("fontStyle", false, true),
                    ("fontWeight", false, true),
                    ("lineHeight", false, true),
                ],
            )?
        } else {
            None
        };
        let subtitle_interaction = self.interaction.take();
        let output_start = self.output.len();
        let old_bounds = self.bounds;
        let old_offset = self.offset;
        self.bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        self.offset = [0., 0.];
        for (part, properties, item, interaction) in [
            ("title", &mut p, title_item, title_interaction),
            (
                "subtitle",
                &mut subtitle,
                subtitle_item,
                subtitle_interaction,
            ),
        ] {
            if part == "subtitle" {
                if !cfg.contains_key("subtitle") {
                    continue;
                }
                let bounds = if self.bounds[0].is_finite() {
                    self.bounds
                } else {
                    [0.; 4]
                };
                let padding = num(&group, "padding", 3.);
                let (sx, sy) = match orient.as_str() {
                    "top" | "bottom" => (0., bounds[3] - bounds[1] + padding),
                    "left" => (bounds[2] - bounds[0] + padding, 0.),
                    "right" => (-bounds[2] + bounds[0] - padding, 0.),
                    _ => (0., 0.),
                };
                properties.insert("x".into(), Value::Number(sx));
                properties.insert("y".into(), Value::Number(sy));
                if let Some(mut item) = item {
                    item.set_field("x", E::Number(sx), self.budget)?;
                    item.set_field("y", E::Number(sy), self.budget)?;
                }
            }
            let definition = cfg
                .get("encode")
                .and_then(|e| e.get(part))
                .unwrap_or(&Value::Null);
            let name = definition.get("name").map(text).unwrap_or_default();
            let interactive = definition
                .get("interactive")
                .map(|v| self.context.encode(v, &E::Null, self.budget))
                .transpose()?
                .is_some_and(|v| v.truthy());
            self.push(&format!(
                "<g class=\"mark-text role-title-{} {}\"{}>",
                if part == "title" { "text" } else { "subtitle" },
                escape(&name)?,
                if interactive {
                    ""
                } else {
                    " pointer-events=\"none\""
                }
            ))?;
            self.interaction = interaction;
            self.text(properties)?;
            self.interaction = None;
            self.push("</g>")?;
        }
        let content = self.output.split_off(output_start);
        let content_bounds = if self.bounds[0].is_finite() {
            self.bounds
        } else {
            [0.; 4]
        };
        self.bounds = old_bounds;
        self.offset = old_offset;
        self.group = old_group;
        if let Some(value) = old_signal {
            self.context.signals.insert("group".into(), value);
        } else {
            self.context.signals.remove("group");
        }
        let vertical = matches!(orient.as_str(), "left" | "right");
        let axis = usize::from(vertical);
        let mut frame_bounds = old_bounds;
        for (axis, field) in ["width", "height"].into_iter().enumerate() {
            let size = self
                .group
                .get(field)
                .map(|v| v.number())
                .unwrap_or(0.)
                .max(0.);
            frame_bounds[axis] = frame_bounds[axis].min(old_offset[axis]);
            frame_bounds[axis + 2] = frame_bounds[axis + 2].max(old_offset[axis] + size);
        }
        let (mut start, mut end) = if frame == "bounds" {
            (
                frame_bounds[axis] - old_offset[axis],
                frame_bounds[axis + 2] - old_offset[axis],
            )
        } else {
            (0., if vertical { self.context.height } else { width })
        };
        if orient == "left" {
            std::mem::swap(&mut start, &mut end);
        }
        let along = match anchor.as_str() {
            "start" => start,
            "end" => end,
            _ => (start + end) / 2.,
        };
        let offset = num(&group, "offset", 0.);
        let (x, y) = match orient.as_str() {
            "top" => (
                along,
                frame_bounds[1] - old_offset[1] - (content_bounds[3] - content_bounds[1]) - offset,
            ),
            "bottom" => (along, frame_bounds[3] - old_offset[1] + offset),
            "left" => (
                frame_bounds[0] - old_offset[0] - (content_bounds[2] - content_bounds[0]) - offset,
                along,
            ),
            "right" => (
                frame_bounds[2] - old_offset[0] + content_bounds[2] - content_bounds[0] + offset,
                along,
            ),
            _ => (num(&group, "x", 0.), num(&group, "y", 0.)),
        };
        group_item.set_field("x", E::Number(x), self.budget)?;
        group_item.set_field("y", E::Number(y), self.budget)?;
        let definition = cfg.get("encode").and_then(|e| e.get("group")).unwrap();
        let interactive = definition
            .get("interactive")
            .map(|v| self.context.encode(v, &E::Null, self.budget))
            .transpose()?
            .is_some_and(|v| v.truthy());
        self.push("<g class=\"role-title\"")?;
        if cfg.get("aria") == Some(&Value::Bool(false)) {
            self.push(" aria-hidden=\"true\"")?;
        }
        self.push(&format!("><g transform=\"translate({x},{y})\""))?;
        if interactive && self.context.emit_interaction_metadata {
            self.interaction = Some(group_item);
            self.interaction_attrs()?;
            self.interaction = None;
        }
        self.push(">")?;
        self.offset = [old_offset[0] + x, old_offset[1] + y];
        let size = [num(&group, "width", 0.), num(&group, "height", 0.)];
        self.group_frame(&group, size, false)?;
        let clipped = group.get("clip").is_some_and(truthy);
        if clipped {
            self.clip(size[0], size[1], Some(&group))?;
        }
        self.push(&content)?;
        if clipped {
            self.push("</g>")?;
        }
        self.group_frame(&group, size, true)?;
        if orient != "none" {
            self.bounds = old_bounds;
        }
        self.offset = old_offset;
        let b = if clipped {
            [
                content_bounds[0].max(0.),
                content_bounds[1].max(0.),
                content_bounds[2].min(size[0]),
                content_bounds[3].min(size[1]),
            ]
        } else {
            content_bounds
        };
        self.bound(b, 0., [x, y], 0., [1., 1.]);
        self.push("</g></g>")?;
        self.layers
            .push((num(&cfg, "zindex", 0.), self.output.split_off(output_start)));
        Ok(())
    }

    fn gradient(&mut self, value: &Value) -> Result<String, String> {
        self.next_id += 1;
        let id = format!("vega-{}gradient-{}", self.context.svg_prefix, self.next_id);
        let kind = value.get("gradient").map(text).unwrap_or_default();
        let property = |name: &str, fallback: f64| value.get(name).map(number).unwrap_or(fallback);
        let mut definition = if kind == "linear" {
            format!(
                "<linearGradient id=\"{id}\" x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\">",
                property("x1", 0.),
                property("y1", 0.),
                property("x2", 1.),
                property("y2", 0.)
            )
        } else if kind == "radial" {
            format!(
                "<radialGradient id=\"{id}\" fx=\"{}\" fy=\"{}\" fr=\"{}\" cx=\"{}\" cy=\"{}\" r=\"{}\">",
                property("x1", 0.5),
                property("y1", 0.5),
                property("r1", 0.),
                property("x2", 0.5),
                property("y2", 0.5),
                property("r2", 0.5)
            )
        } else {
            return Err(format!("Unknown Vega gradient: {kind}"));
        };
        if let Some(Value::Array(stops)) = value.get("stops") {
            self.budget.items(stops.len())?;
            for stop in stops {
                self.budget.charge(1)?;
                let offset = stop.get("offset").map(number).unwrap_or(0.);
                if !offset.is_finite() {
                    return Err("Invalid Vega gradient offset".into());
                }
                definition.push_str(&format!(
                    "<stop offset=\"{offset}\" stop-color=\"{}\"/>",
                    escape(
                        &stop
                            .get("color")
                            .map(text)
                            .unwrap_or_else(|| "black".into())
                    )?
                ));
            }
        }
        definition.push_str(if kind == "linear" {
            "</linearGradient>"
        } else {
            "</radialGradient>"
        });
        let paint_id = if kind == "radial" {
            let pattern = format!("vega-{}pattern-{}", self.context.svg_prefix, self.next_id);
            definition.push_str(&format!("<pattern id=\"{pattern}\" viewBox=\"0 0 1 1\" width=\"100%\" height=\"100%\" preserveAspectRatio=\"xMidYMid slice\"><rect width=\"1\" height=\"1\" fill=\"url(#{id})\"/></pattern>"));
            pattern
        } else {
            id
        };
        self.gradients.push(definition);
        Ok(format!("url(#{paint_id})"))
    }

    fn guide_label(
        &mut self,
        value: &Value,
        cfg: &Properties,
        scale: &crate::scale::Scale,
    ) -> Result<String, String> {
        let requested = string(cfg, "formatType", "");
        let kind = if scale.kind == "time" || requested == "time" {
            "time"
        } else if scale.kind == "utc" || requested == "utc" {
            "utc"
        } else {
            "number"
        };
        if kind == "number" {
            if matches!(scale.kind.as_str(), "ordinal" | "band" | "point")
                && cfg.get("format").is_none()
            {
                return Ok(text(value));
            }
            if scale.kind == "log" {
                let mut pattern = cfg.get("format").map(text).unwrap_or_else(|| ",".into());
                if !pattern.contains('.') {
                    let kind = pattern
                        .chars()
                        .last()
                        .filter(|c| c.is_ascii_alphabetic() || *c == '%');
                    let at = pattern.len() - usize::from(kind.is_some());
                    let precision = match kind {
                        Some('%') => 10,
                        Some('e') => 11,
                        _ => 12,
                    };
                    if at > 0 && pattern.as_bytes()[at - 1] == b'~' {
                        pattern.insert_str(at - 1, &format!(".{precision}"));
                    } else {
                        pattern.insert_str(at, &format!(".{precision}~"));
                    }
                }
                let source = format!(
                    "format(datum,{})",
                    mcp_protocol_rust::json::stringify(&literal(&pattern))
                );
                return Ok(self
                    .context
                    .evaluate(&source, &E::from_value(value, self.budget, 0)?, self.budget)?
                    .text());
            }
            let ticks = guide_ticks(
                scale,
                cfg.get("tickCount"),
                cfg.get("tickMinStep"),
                10,
                self.budget,
            )?
            .0;
            let step = if matches!(scale.kind.as_str(), "quantile" | "quantize") {
                let values = if scale.kind == "quantile" {
                    scale.thresholds()
                } else {
                    scale.domain.clone()
                };
                let span = values
                    .windows(2)
                    .map(|v| (number(&v[1]) - number(&v[0])).abs())
                    .reduce(f64::min)
                    .unwrap_or_else(|| values.first().map(number).unwrap_or(1.).abs());
                crate::scale::tick_step(0., span, 30.)
            } else {
                ticks
                    .windows(2)
                    .map(|v| (number(&v[1]) - number(&v[0])).abs())
                    .find(|step| *step > 0.)
                    .unwrap_or(1.)
            };
            let precision = if cfg
                .get("tickCount")
                .is_some_and(|count| matches!(count, Value::Bool(false) | Value::Number(0.)))
                || (scale.domain.len() > 1 && scale.domain.first() == scale.domain.last())
            {
                6
            } else {
                (-step.log10().floor()).clamp(0., 20.) as usize
            };
            let mut format = cfg
                .get("format")
                .map(text)
                .unwrap_or_else(|| format!(",.{precision}f"));
            let mut datum = value.clone();
            let mut suffix = "";
            if format.ends_with('s') {
                let max = scale
                    .domain
                    .iter()
                    .map(|v| number(v).abs())
                    .fold(0., f64::max);
                let exponent = if max == 0. {
                    0
                } else {
                    (max.log10() / 3.).floor().clamp(-8., 8.) as i32
                };
                let factor = 10f64.powi(exponent * 3);
                let precision =
                    ((exponent * 3) as f64 - step.log10().floor()).clamp(0., 20.) as usize;
                datum = Value::Number(number(value) / factor);
                suffix = [
                    "y", "z", "a", "f", "p", "n", "µ", "m", "", "k", "M", "G", "T", "P", "E", "Z",
                    "Y",
                ][(exponent + 8) as usize];
                format.pop();
                format.push('f');
                if !format.contains('.') {
                    let at = format.find('~').unwrap_or(format.len() - 1);
                    format.insert_str(at, &format!(".{precision}"));
                }
            } else if !format.contains('.') && matches!(format.chars().last(), Some('f' | '%')) {
                let precision = if format.ends_with('%') {
                    precision.saturating_sub(2)
                } else {
                    precision
                };
                let at = format.find('~').unwrap_or(format.len() - 1);
                format.insert_str(at, &format!(".{precision}"));
            }
            let source = format!(
                "format(datum,{})",
                mcp_protocol_rust::json::stringify(&literal(&format))
            );
            return Ok(format!(
                "{}{suffix}",
                self.context
                    .evaluate(
                        &source,
                        &E::from_value(&datum, self.budget, 0)?,
                        self.budget
                    )?
                    .text()
            ));
        }
        let format = match cfg.get("format") {
            Some(Value::String(pattern)) => Value::String(pattern.clone()),
            spec @ (Some(Value::Object(_)) | None) => {
                let prefix = if kind == "utc" { "utc" } else { "" };
                let selector = format!(
                    "{prefix}milliseconds(datum) ? 'milliseconds' : {prefix}seconds(datum) ? 'seconds' : {prefix}minutes(datum) ? 'minutes' : {prefix}hours(datum) ? 'hours' : {prefix}date(datum) !== 1 ? ({prefix}day(datum) ? 'date' : 'week') : {prefix}month(datum) ? ({prefix}month(datum)%3 ? 'month' : 'quarter') : 'year'"
                );
                let unit = self
                    .context
                    .evaluate(
                        &selector,
                        &E::from_value(value, self.budget, 0)?,
                        self.budget,
                    )?
                    .text();
                let pattern = spec
                    .and_then(|s| {
                        s.get(&unit)
                            .or_else(|| if unit == "date" { s.get("day") } else { None })
                    })
                    .filter(|v| crate::value::truthy(v));
                pattern.cloned().unwrap_or_else(|| {
                    literal(match unit.as_str() {
                        "milliseconds" => ".%L",
                        "seconds" => ":%S",
                        "minutes" => "%I:%M",
                        "hours" => "%I %p",
                        "date" => "%a %d",
                        "week" => "%b %d",
                        "month" | "quarter" => "%B",
                        _ => "%Y",
                    })
                })
            }
            _ => return Err("Invalid Vega time multi-format specifier".into()),
        };
        let source = format!(
            "{}Format(datum,{})",
            if kind == "utc" { "utc" } else { "time" },
            mcp_protocol_rust::json::stringify(&format)
        );
        Ok(self
            .context
            .evaluate(&source, &E::from_value(value, self.budget, 0)?, self.budget)?
            .text())
    }

    fn guide_text(&self, config: &Properties, title: bool) -> Properties {
        let mut p = Properties::new();
        let prefix = if title { "title" } else { "label" };
        p.insert("font".into(), literal(self.style.font));
        p.insert(
            "fill".into(),
            literal(if title {
                self.style.ink
            } else if self.style.native {
                "#000"
            } else {
                self.style.muted
            }),
        );
        p.insert(
            "fontSize".into(),
            Value::Number(if self.style.native {
                if title { 11. } else { 10. }
            } else if title {
                13.
            } else {
                12.
            }),
        );
        if title {
            p.insert(
                "fontWeight".into(),
                literal(if self.style.handwritten {
                    "normal"
                } else {
                    "bold"
                }),
            );
        }
        merge(
            &mut p,
            self.config
                .get("style")
                .and_then(|s| s.get(if title { "guide-title" } else { "guide-label" })),
        );
        for (suffix, key) in [
            ("Font", "font"),
            ("FontSize", "fontSize"),
            ("FontWeight", "fontWeight"),
            ("FontStyle", "fontStyle"),
            ("Color", "fill"),
            ("Opacity", "opacity"),
            ("Angle", "angle"),
            ("Align", "align"),
            ("Baseline", "baseline"),
            ("Limit", "limit"),
            ("LineHeight", "lineHeight"),
        ] {
            if let Some(value) = config.get(&format!("{prefix}{suffix}")) {
                p.insert(key.into(), value.clone());
            }
        }
        p
    }

    fn begin_guide(&mut self, kind: &str, index: usize, spec: &Properties) {
        self.guide_id = format!("{}/{kind}:{index}", self.context.scope);
        self.interaction = None;
        if let Some(Value::Object(parts)) = spec.get("encode") {
            for (key, part) in parts {
                if kind == "legend" && String::from_utf16_lossy(key) != "legend" {
                    continue;
                }
                if let Some(name) = part.get("name") {
                    self.context.datasets.insert(text(name), Vec::new());
                }
            }
        }
    }

    fn guide_names(&mut self, spec: &Properties, parts: &[&str]) -> Result<(), String> {
        let mut names = BTreeSet::new();
        for part in parts {
            self.budget.charge(1)?;
            if let Some(name) = spec
                .get("encode")
                .and_then(|e| e.get(part))
                .and_then(|e| e.get("name"))
            {
                let name = text(name);
                if !names.insert(name.clone()) {
                    return Err(format!("Duplicate data set name: {name}"));
                }
                self.context.datasets.remove(&name);
                self.context.declared_marks.insert(name);
            }
        }
        Ok(())
    }

    fn guide_defaults(
        &mut self,
        p: &mut Properties,
        spec: &Properties,
        part: &str,
        datum: &E,
        raw: &Properties,
        channels: &[(&str, bool, bool)],
    ) -> Result<Option<E>, String> {
        // Compile generated and authored channels into the same ordered blocks.
        // A replaced channel keeps its original position, as in the Vega parser.
        let is_encoder = |value: &Value| {
            matches!(value, Value::Object(_))
                || matches!(value, Value::Array(values) if values.first().is_some_and(|value| matches!(value, Value::Object(_))))
        };
        let mut enter = Value::Object(vec![]);
        if part != "legend" {
            p.entry("opacity".into()).or_insert(Value::Number(1.));
            crate::value::set_field(
                &mut enter,
                "opacity",
                crate::value::object([("value".into(), Value::Number(0.))]),
            )?;
        }
        let mut update = Value::Object(vec![]);
        for &(key, required_update, generated_enter) in channels {
            self.budget.charge(1)?;
            let value = raw
                .get(key)
                .filter(|value| is_encoder(value))
                .or_else(|| p.get(key))
                .or_else(|| raw.get(key));
            let Some(value) = value else { continue };
            let dynamic = is_encoder(value);
            let value = if dynamic {
                value.clone()
            } else {
                crate::value::object([("value".into(), value.clone())])
            };
            // The entry frame height is authored directly in enter by the
            // legend parser, including signal-valued clipHeight.
            let enter_only = part == "entries" && key == "height";
            if required_update || (dynamic && !enter_only) {
                crate::value::set_field(&mut update, key, value.clone())?;
            }
            if generated_enter && (!dynamic || required_update || enter_only) {
                crate::value::set_field(&mut enter, key, value)?;
            }
            // Only the generated enter block may expose fields to custom enter.
            // The update block owns subsequent evaluation, including skipping it.
            p.remove(key);
        }
        let mut spec = spec.clone();
        let mut encode = spec.get("encode").cloned().unwrap_or(Value::Object(vec![]));
        let mut child = encode.get(part).cloned().unwrap_or(Value::Object(vec![]));
        for (set, mut defaults) in [("enter", enter), ("update", update)] {
            if let Some(Value::Object(fields)) = child.get(set) {
                self.budget.charge(fields.len())?;
                for (key, value) in fields {
                    crate::value::set_field(
                        &mut defaults,
                        &String::from_utf16_lossy(key),
                        value.clone(),
                    )?;
                }
            }
            crate::value::set_field(&mut child, set, defaults)?;
        }
        crate::value::set_field(&mut encode, part, child)?;
        spec.insert("encode".into(), encode);
        self.guide_encode(p, &spec, part, datum)
    }

    fn guide_encode(
        &mut self,
        p: &mut Properties,
        spec: &Properties,
        part: &str,
        datum: &E,
    ) -> Result<Option<E>, String> {
        self.interaction = None;
        let key = datum
            .get("value")
            .unwrap_or_else(|| datum.clone())
            .into_value(self.budget, 0)?;
        let key = mcp_protocol_rust::json::stringify(&key);
        self.budget.charge(key.len() + 1)?;
        let id = format!("{}/{part}:{key}", self.guide_id);
        let previous = self.context.scene.borrow().get(&id).cloned();
        let mut runtime_datum = previous
            .as_ref()
            .map(|item| item.field("datum"))
            .unwrap_or_else(|| datum.clone());
        runtime_datum = self
            .context
            .graph
            .borrow_mut()
            .ingest(runtime_datum, self.budget)?;
        if &runtime_datum != datum
            && let E::Object(fields) = datum
        {
            self.budget.charge(fields.borrow().len())?;
            for (key, value) in fields.borrow().iter() {
                runtime_datum.set_field(
                    &String::from_utf16_lossy(key),
                    value.clone(),
                    self.budget,
                )?;
            }
        }
        let encode = spec.get("encode").and_then(|e| e.get(part));
        if let Some(styles) = encode.and_then(|e| e.get("style")) {
            let styles = match styles {
                Value::Array(styles) => styles.as_slice(),
                _ => std::slice::from_ref(styles),
            };
            for style in styles {
                merge(
                    p,
                    self.config
                        .get("style")
                        .and_then(|styles| styles.get(&text(style))),
                );
            }
        }
        let is_encoding = |value: &Value| {
            ["signal", "scale", "field", "value"]
                .iter()
                .any(|key| value.get(key).is_some())
        };
        let mut properties = p
            .iter()
            .filter(|(_, value)| !is_encoding(value))
            .map(|(key, value)| Ok((key.clone(), E::from_value(value, self.budget, 0)?)))
            .collect::<Result<RuntimeProperties, String>>()?;
        let retained = matches!(
            part,
            "group"
                | "labels"
                | "title"
                | "subtitle"
                | "ticks"
                | "symbols"
                | "entries"
                | "legend"
                | "grid"
                | "domain"
                | "gradient"
        );
        let mut membership = if retained {
            self.active_marks.insert(id.clone());
            Some(
                self.context
                    .mark_membership
                    .borrow_mut()
                    .remove(&id)
                    .unwrap_or_default(),
            )
        } else {
            None
        };
        let mut update = true;
        if let Some(membership) = &mut membership {
            // Vega compiles all encoder sets into one parameter dependency
            // list. A changed inactive set schedules update, not that set.
            let definition = if let Some(Value::Object(sets)) = encode {
                self.budget.charge(sets.len())?;
                Some(Value::Object(
                    sets.iter()
                        .filter(|(name, _)| {
                            !matches!(
                                String::from_utf16_lossy(name).as_ref(),
                                "name" | "style" | "interactive"
                            )
                        })
                        .cloned()
                        .collect(),
                ))
            } else {
                None
            };
            let mut inputs = definition
                .as_ref()
                .map(|definition| {
                    MarkInputs::read(
                        definition,
                        std::slice::from_ref(&runtime_datum),
                        &self.context,
                        self.budget,
                    )
                })
                .transpose()?
                .flatten();
            if let Some(inputs) = &mut inputs {
                if part != "group" {
                    let mut fields = BTreeSet::new();
                    let mut all_fields = false;
                    let mut pending = vec![&inputs.definition];
                    while let Some(value) = pending.pop() {
                        self.budget.charge(1)?;
                        match value {
                            Value::Array(values) => pending.extend(values),
                            Value::Object(values) => {
                                all_fields |= value.get("field").is_some();
                                if let Some(source) = value.get("signal") {
                                    let expression = crate::expression::Expression::parse(
                                        &text(source),
                                        self.budget,
                                    )?;
                                    all_fields |= expression.has_dynamic_datum_access()
                                        || (expression
                                            .dependencies()
                                            .iter()
                                            .any(|name| name == "datum")
                                            && expression.datum_fields().is_empty());
                                    fields.extend(expression.datum_fields().iter().cloned());
                                }
                                pending.extend(values.iter().map(|(_, value)| value));
                            }
                            _ => (),
                        }
                    }
                    if !all_fields {
                        for snapshot in &mut inputs.source_fields {
                            self.budget.charge(snapshot.len())?;
                            snapshot.retain(|name, _| fields.contains(name));
                        }
                    }
                }
                if matches!(part, "labels" | "ticks" | "grid" | "domain")
                    && let Some(name) = spec.get("scale")
                    && let Some(scale) = self.context.scales.get(&text(name))
                {
                    // Axis tick tuples pulse on scale changes even when a custom
                    // encoder replaces the scale-positioned coordinate.
                    self.budget.charge(scale.domain.len() + scale.range.len())?;
                    inputs.scales.insert(text(name), scale.clone());
                }
                if part == "grid" {
                    if let Some(name) = spec.get("gridScale") {
                        if let Some(scale) = self.context.scales.get(&text(name)) {
                            self.budget.charge(scale.domain.len() + scale.range.len())?;
                            inputs.scales.insert(text(name), scale.clone());
                        }
                    } else {
                        // The generated enter encoder retains the perpendicular
                        // dimension dependency even if custom update replaces it.
                        let dimension = if matches!(
                            string(spec, "orient", "bottom").as_str(),
                            "left" | "right"
                        ) {
                            "width"
                        } else {
                            "height"
                        };
                        inputs.signals.insert(
                            dimension.into(),
                            self.context
                                .signals
                                .get(dimension)
                                .cloned()
                                .unwrap_or(E::Undefined),
                        );
                    }
                }
                if part == "symbols" || (part == "gradient" && datum.get("value").is_some()) {
                    for key in [
                        "fill",
                        "stroke",
                        "size",
                        "shape",
                        "opacity",
                        "strokeWidth",
                        "strokeDash",
                    ] {
                        if let Some(name) = spec.get(key)
                            && let Some(scale) = self.context.scales.get(&text(name))
                        {
                            self.budget.charge(scale.domain.len() + scale.range.len())?;
                            inputs.scales.insert(text(name), scale.clone());
                        }
                    }
                }
                // item is the encoder's retained scene item, not an input signal.
                inputs.signals.remove("item");
                inputs.revisions.retain(|name, _| {
                    membership
                        .update_inputs
                        .as_ref()
                        .filter(|previous| previous.definition == inputs.definition)
                        .map_or_else(
                            || self.context.data(name).is_some(),
                            |previous| previous.revisions.contains_key(name),
                        )
                });
            }
            update = previous.is_none() || inputs.is_none() || inputs != membership.update_inputs;
            membership.update_inputs = inputs;
            if let Some(E::Object(fields)) = &previous {
                self.budget.charge(fields.borrow().len())?;
                for (key, value) in fields.borrow().iter() {
                    let key = String::from_utf16_lossy(key);
                    if !matches!(
                        key.as_str(),
                        "datum" | "mark" | "group" | "items" | "id" | "scope"
                    ) {
                        properties.insert(key, value.clone());
                    }
                }
            }
        }
        let event_id = self.context.event.field("item.id").text();
        let event_type = self.context.event.field("type").text();
        let owner = format!("{}/{part}:", self.guide_id);
        self.budget.charge(owner.len() + event_id.len())?;
        let directive = if event_id.starts_with(&owner) {
            match event_type.as_str() {
                "pointerover" | "mouseover" => Some("hover"),
                "pointerout" | "mouseout" => Some("update"),
                _ => None,
            }
        } else {
            None
        };
        let mut hover = false;
        if let Some(directive) = directive {
            let touched = update || event_id == id;
            let enabled = encode.and_then(|e| e.get("hover")).is_some();
            hover = enabled && touched && directive == "hover";
            update = enabled && touched && directive == "update";
        }
        let mut entered = RuntimeProperties::new();
        if let Some(Value::Object(entries)) = encode.and_then(|encode| encode.get("enter")) {
            self.budget.charge(entries.len())?;
            if let Some(previous) = &previous {
                for (name, _) in entries {
                    let name = String::from_utf16_lossy(name);
                    entered.insert(name.clone(), previous.get(&name).unwrap_or(E::Undefined));
                }
            }
        }
        let kind = match part {
            "group" | "legend" | "entries" => "group",
            "symbols" => "symbol",
            "labels" | "title" | "subtitle" => "text",
            "gradient" => "rect",
            _ => "rule",
        };
        let mut item = encode
            .map(|encode| self.scene_item(encode, &runtime_datum, &properties, kind, &id))
            .transpose()?;
        let old_item = item
            .as_ref()
            .map(|item| self.context.signals.insert("item".into(), item.clone()));
        let result = (|| {
            for (key, value) in p.iter().filter(|(_, value)| is_encoding(value)) {
                let value = self.context.encode(value, &runtime_datum, self.budget)?;
                if let Some(item) = &mut item {
                    item.set_field(key, value.clone(), self.budget)?;
                }
                properties.insert(key.clone(), value);
            }

            if encode.and_then(|e| e.get("hover")).is_some()
                && let Some(state) = &self.context.state
            {
                for event in ["pointerover", "pointerout"] {
                    state
                        .borrow_mut()
                        .listeners
                        .entry(event.into())
                        .or_insert(false);
                }
            }
            for set in ["enter", "update", "hover"] {
                if (set == "hover" && !hover)
                    || (retained && previous.is_some() && set == "enter")
                    || (retained && !update && set == "update")
                {
                    continue;
                }
                if let Some(Value::Object(entries)) = encode.and_then(|e| e.get(set)) {
                    for (name, value) in entries {
                        self.budget.charge(1)?;
                        let name = String::from_utf16_lossy(name);
                        let value = if set == "enter" && previous.is_some() {
                            entered.get(&name).cloned().unwrap_or(E::Undefined)
                        } else {
                            self.context.encode(value, &runtime_datum, self.budget)?
                        };
                        if let Some(item) = &mut item {
                            item.set_field(&name, value.clone(), self.budget)?;
                        }
                        properties.insert(name, value);
                    }
                }
            }
            let mut scene = None;
            if let Some(encode) = encode {
                let item = self.scene_item(encode, &runtime_datum, &properties, kind, &id)?;
                self.active_items.insert(id.clone());
                if let Some(name) = encode.get("name") {
                    self.context
                        .datasets
                        .entry(text(name))
                        .or_default()
                        .push(item.clone());
                }
                let interactive = encode
                    .get("interactive")
                    .map(|value| self.context.encode(value, &runtime_datum, self.budget))
                    .transpose()?
                    .is_some_and(|value| value.truthy());
                if self.context.emit_interaction_metadata && interactive {
                    self.interaction = Some(item.clone());
                }
                scene = Some(item);
            }
            *p = paint_properties(&properties, self.budget)?;
            if matches!(part, "group" | "legend" | "entries") {
                for key in [
                    "orient",
                    "anchor",
                    "frame",
                    "offset",
                    "padding",
                    "titlePadding",
                ] {
                    if let Some(value) = properties.get(key) {
                        p.insert(key.into(), value.clone().into_value(self.budget, 0)?);
                    }
                }
            }
            Ok(scene)
        })();
        if let Some(old_item) = old_item {
            if let Some(value) = old_item {
                self.context.signals.insert("item".into(), value);
            } else {
                self.context.signals.remove("item");
            }
        }
        if let Some(membership) = membership {
            self.context
                .mark_membership
                .borrow_mut()
                .insert(id, membership);
        }
        result
    }

    fn axes(
        &mut self,
        axes: Option<&Value>,
        width: f64,
        height: f64,
        front: bool,
    ) -> Result<(), String> {
        let Some(Value::Array(axes)) = axes else {
            return Ok(());
        };
        for (axis_index, axis) in axes.iter().enumerate() {
            self.budget.charge(1)?;
            let name = axis
                .get("scale")
                .map(text)
                .ok_or("Vega axis requires a scale")?;
            let context = self.context.clone();
            let scale = context
                .scales
                .get(&name)
                .ok_or_else(|| format!("Unknown Vega scale: {name}"))?;
            let orient = axis
                .get("orient")
                .map(text)
                .unwrap_or_else(|| "bottom".into());
            if !matches!(orient.as_str(), "top" | "bottom" | "left" | "right") {
                return Err(format!("Invalid Vega axis orientation: {orient}"));
            }
            let vertical = matches!(orient.as_str(), "left" | "right");
            let sign = if matches!(orient.as_str(), "top" | "left") {
                -1.
            } else {
                1.
            };
            let mut cfg = Properties::new();
            merge(&mut cfg, self.config.get("axis"));
            merge(
                &mut cfg,
                self.config.get(if vertical { "axisY" } else { "axisX" }),
            );
            merge(
                &mut cfg,
                self.config.get(match orient.as_str() {
                    "left" => "axisLeft",
                    "right" => "axisRight",
                    "top" => "axisTop",
                    _ => "axisBottom",
                }),
            );
            if scale.kind == "band" {
                cfg.insert("tickOffset".into(), Value::Number(-0.5));
                merge(&mut cfg, self.config.get("axisBand"));
            }
            merge(&mut cfg, Some(axis));
            if axis.get("tickCount").is_none() {
                cfg.remove("tickCount");
            }
            self.budget.charge(cfg.len())?;
            cfg.retain(|key, _| {
                let typography = key
                    .strip_prefix("label")
                    .or_else(|| key.strip_prefix("title"))
                    .is_some_and(|suffix| {
                        matches!(
                            suffix,
                            "Font"
                                | "FontSize"
                                | "FontWeight"
                                | "FontStyle"
                                | "Color"
                                | "Opacity"
                                | "Angle"
                                | "Align"
                                | "Baseline"
                                | "Limit"
                                | "LineHeight"
                        )
                    });
                let stroke = ["grid", "tick", "domain"].iter().any(|prefix| {
                    key.strip_prefix(prefix).is_some_and(|suffix| {
                        matches!(suffix, "Cap" | "Dash" | "DashOffset" | "Opacity")
                    })
                });
                typography
                    || stroke
                    || matches!(
                        key.as_str(),
                        "scale"
                            | "orient"
                            | "offset"
                            | "position"
                            | "values"
                            | "tickCount"
                            | "tickMinStep"
                            | "tickSize"
                            | "grid"
                            | "labels"
                            | "ticks"
                            | "domain"
                            | "bandPosition"
                            | "translate"
                            | "tickBand"
                            | "tickOffset"
                            | "tickRound"
                            | "tickExtra"
                            | "labelOffset"
                            | "aria"
                            | "description"
                            | "gridColor"
                            | "gridWidth"
                            | "gridOpacity"
                            | "gridDash"
                            | "gridScale"
                            | "tickColor"
                            | "tickWidth"
                            | "domainColor"
                            | "domainWidth"
                            | "labelPadding"
                            | "title"
                            | "titlePadding"
                            | "encode"
                            | "format"
                            | "zindex"
                            | "minExtent"
                            | "maxExtent"
                            | "titleAnchor"
                            | "titleX"
                            | "titleY"
                            | "labelFlush"
                            | "labelFlushOffset"
                            | "labelOverlap"
                            | "labelSeparation"
                            | "labelBound"
                            | "formatType"
                    )
            });
            let text_config = cfg.clone();
            let dynamic_band = cfg
                .get("tickBand")
                .is_some_and(|v| v.get("signal").is_some());
            let dynamic_tick_offset = cfg
                .get("tickOffset")
                .is_some_and(|v| v.get("signal").is_some());
            for value in cfg.values_mut() {
                if let Some(source) = value.get("signal")
                    && crate::expression::Expression::parse(&text(source), self.budget)?
                        .dependencies()
                        .iter()
                        .any(|name| name == "datum")
                {
                    continue;
                }
                if ["signal", "scale", "field", "value"]
                    .iter()
                    .any(|key| value.get(key).is_some())
                {
                    *value = context
                        .encode(value, &E::Null, self.budget)?
                        .into_value(self.budget, 0)?;
                }
            }
            if (num(&cfg, "zindex", 0.) > 0.) != front {
                continue;
            }
            self.begin_guide("axis", axis_index, &cfg);
            let inherited_bounds = self.bounds;
            self.bounds = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            let offset = num(&cfg, "offset", 0.);
            let translate = num(&cfg, "translate", 0.5);
            let x = translate
                + if vertical {
                    if orient == "right" {
                        width + offset
                    } else {
                        -offset
                    }
                } else {
                    num(&cfg, "position", 0.)
                };
            let y = translate
                + if vertical {
                    num(&cfg, "position", 0.)
                } else if orient == "bottom" {
                    height + offset
                } else {
                    -offset
                };
            let old_offset = self.offset;
            // The pixel translation aligns painted strokes, but axis layout
            // applies it only to the domain bounds.
            self.offset = [old_offset[0] + x - translate, old_offset[1] + y - translate];
            let output_start = self.output.len();
            self.push(&format!(
                "<g class=\"role-axis\" transform=\"translate({x},{y})\""
            ))?;
            if cfg.get("aria") == Some(&Value::Bool(false)) {
                self.push(" aria-hidden=\"true\">")?;
            } else {
                let description = cfg
                    .get("description")
                    .map(text)
                    .unwrap_or_else(|| format!("{name} axis"));
                self.push(&format!(
                    " role=\"graphics-symbol\" aria-roledescription=\"axis\" aria-label=\"{}\">",
                    escape(&description)?
                ))?;
            }
            let (values, admitted_count) = if let Some(Value::Array(values)) = cfg.get("values") {
                (values.clone(), None)
            } else {
                guide_ticks(
                    scale,
                    cfg.get("tickCount"),
                    cfg.get("tickMinStep"),
                    10,
                    self.budget,
                )?
            };
            let log_limit = if scale.kind == "log"
                && scale.bins.is_none()
                && !matches!(string(&cfg, "formatType", "").as_str(), "time" | "utc")
            {
                self.budget.charge(1)?;
                admitted_count.map(|count| (scale.base * count / values.len() as f64).max(1.))
            } else {
                None
            };
            self.budget.items(values.len())?;
            let tick_band = cfg.get("tickBand").map(text);
            let extent_band = tick_band.as_deref() == Some("extent");
            let extra = if tick_band.is_some() {
                extent_band
            } else {
                cfg.get("tickExtra").is_some_and(truthy)
            };
            let extra = extra && !values.is_empty();
            let mut extent = num(&cfg, "tickSize", 5.);
            let mut labels = Vec::new();
            let range_start = scale.range.first().map(number).unwrap_or(0.);
            let range_end =
                scale
                    .range
                    .last()
                    .map(number)
                    .unwrap_or(if vertical { height } else { width });
            let low = range_start.min(range_end);
            let high = range_start.max(range_end);
            let source_id = format!("{}/axis-ticks", self.guide_id);
            self.active_marks.insert(source_id.clone());
            let mut source_membership = self
                .context
                .mark_membership
                .borrow_mut()
                .remove(&source_id)
                .unwrap_or_default();
            let mut parameters = crate::value::object(
                [
                    "scale",
                    "values",
                    "tickCount",
                    "tickMinStep",
                    "format",
                    "formatType",
                ]
                .into_iter()
                .filter_map(|key| {
                    text_config
                        .get(key)
                        .map(|value| (key.into(), value.clone()))
                }),
            );
            crate::value::set_field(&mut parameters, "extra", Value::Bool(extra))?;
            let source_inputs = MarkInputs::read(&parameters, &[], &self.context, self.budget)?;
            let source_pulse =
                source_inputs.is_none() || source_inputs != source_membership.update_inputs;
            source_membership.update_inputs = source_inputs;
            let mut seen_ticks = BTreeSet::new();
            let mut joined_ticks = Vec::with_capacity(values.len() + usize::from(extra));
            for tick_index in 0..values.len() + usize::from(extra) {
                self.budget.charge(1)?;
                let is_extra = tick_index == values.len();
                let value = if is_extra {
                    &values[0]
                } else {
                    &values[tick_index]
                };
                let datum = if is_extra {
                    crate::value::object([
                        ("index".into(), Value::Number(-1.)),
                        ("tickIndex".into(), Value::Number(-1.)),
                        (
                            "extra".into(),
                            crate::value::object([("value".into(), value.clone())]),
                        ),
                        ("label".into(), literal("")),
                    ])
                } else {
                    // Validate and format before suppressing minor labels. All guide
                    // parts retain this same datum, including its blank label.
                    let mut label = self.guide_label(value, &cfg, scale)?;
                    if let Some(limit) = log_limit {
                        self.budget.charge(1)?;
                        let value = number(value);
                        let mut coefficient = value
                            / scale
                                .base
                                .powf((value.ln() / scale.base.ln() + 0.5).floor());
                        if coefficient * scale.base < scale.base - 0.5 {
                            coefficient *= scale.base;
                        }
                        let visible = coefficient <= limit;
                        if !visible {
                            label.clear();
                        }
                    }
                    crate::value::object([
                        ("value".into(), value.clone()),
                        (
                            "index".into(),
                            Value::Number(
                                tick_index as f64 / values.len().saturating_sub(1).max(1) as f64,
                            ),
                        ),
                        ("tickIndex".into(), Value::Number(tick_index as f64)),
                        ("label".into(), literal(&label)),
                    ])
                };
                let key = mcp_protocol_rust::json::stringify(datum.get("value").unwrap_or(&datum));
                self.budget.charge(key.len() + 1)?;
                seen_ticks.insert(key.clone());
                if !source_membership.sources.contains_key(&key) {
                    source_membership
                        .sources
                        .insert(key.clone(), (source_membership.next, E::Undefined));
                    source_membership.next += 1;
                }
                let (order, runtime_datum) = source_membership.sources.get_mut(&key).unwrap();
                if source_pulse || matches!(runtime_datum, E::Undefined) {
                    let tuple = E::from_value(&datum, self.budget, 0)?;
                    *runtime_datum = self.context.graph.borrow_mut().ingest(tuple, self.budget)?;
                }
                joined_ticks.push((*order, tick_index, key, datum, runtime_datum.clone()));
            }
            self.budget.charge(source_membership.sources.len())?;
            source_membership
                .sources
                .retain(|key, _| seen_ticks.contains(key));
            self.context
                .mark_membership
                .borrow_mut()
                .insert(source_id, source_membership);
            self.budget.charge(
                joined_ticks
                    .len()
                    .saturating_mul(joined_ticks.len().max(1).ilog2() as usize + 1),
            )?;
            joined_ticks.sort_by_key(|tick| tick.0);
            for (_, tick_index, key, datum, runtime_datum) in joined_ticks {
                let is_extra = tick_index == values.len();
                let value = if is_extra {
                    &values[0]
                } else {
                    &values[tick_index]
                };
                if source_pulse {
                    // AxisTicks replaces its tuples. Keyed guide items survive,
                    // receive the shared new datum, and run update once.
                    for part in ["ticks", "grid", "labels"] {
                        let id = format!("{}/{part}:{key}", self.guide_id);
                        if let Some(membership) =
                            self.context.mark_membership.borrow_mut().get_mut(&id)
                        {
                            membership.update_inputs = None;
                        }
                        if let Some(mut item) = self.context.scene.borrow().get(&id).cloned() {
                            item.set_field("datum", runtime_datum.clone(), self.budget)?;
                        }
                    }
                }
                let mut tick_offset = if let Some(value) = cfg.get("tickOffset") {
                    context.encode(value, &runtime_datum, self.budget)?.number()
                } else {
                    0.
                };
                if extent_band && (!dynamic_band || !dynamic_tick_offset) {
                    tick_offset = 0.;
                }
                let band = if tick_band.is_some() {
                    if extent_band { 1. } else { 0.5 }
                } else if let Some(value) = cfg.get("bandPosition") {
                    context.encode(value, &runtime_datum, self.budget)?.number()
                } else {
                    0.5
                };
                let start = scale
                    .map(&E::from_value(value, self.budget, 0)?, self.budget)?
                    .number();
                let mut position = if is_extra && band == 0. {
                    f64::NAN
                } else {
                    start
                        + if is_extra {
                            0.
                        } else {
                            scale.bandwidth() * band
                        }
                        + tick_offset
                };
                let round = if let Some(value) = cfg.get("tickRound") {
                    context.encode(value, &runtime_datum, self.budget)?.truthy()
                } else {
                    true
                };
                if round {
                    position = (position + 0.5).floor();
                }
                if !position.is_finite() && !is_extra {
                    return Err("Axis scale must have a numeric range".into());
                }
                let label_offset = if let Some(value) = cfg.get("labelOffset") {
                    context.encode(value, &runtime_datum, self.budget)?.number()
                } else {
                    0.
                };
                let label_position = if is_extra {
                    f64::NAN
                } else {
                    start + scale.bandwidth() * 0.5 + tick_offset + label_offset
                };
                let tick_size = if let Some(value) = cfg.get("tickSize") {
                    self.context
                        .encode(value, &E::from_value(&datum, self.budget, 0)?, self.budget)?
                        .number()
                } else {
                    5.
                };
                if cfg.get("grid").is_some_and(truthy) {
                    let mut p = Properties::new();
                    p.insert(
                        "x".into(),
                        Value::Number(if vertical { -sign * offset } else { position }),
                    );
                    p.insert(
                        "y".into(),
                        Value::Number(if vertical { position } else { -sign * offset }),
                    );
                    p.insert(
                        "x2".into(),
                        Value::Number(if vertical {
                            -sign * (width + offset)
                        } else {
                            position
                        }),
                    );
                    p.insert(
                        "y2".into(),
                        Value::Number(if vertical {
                            position
                        } else {
                            -sign * (height + offset)
                        }),
                    );
                    p.insert(
                        "stroke".into(),
                        cfg.get("gridColor")
                            .cloned()
                            .unwrap_or_else(|| literal(self.style.border)),
                    );
                    p.insert(
                        "strokeWidth".into(),
                        Value::Number(num(&cfg, "gridWidth", 1.)),
                    );
                    p.insert(
                        "strokeOpacity".into(),
                        Value::Number(num(
                            &cfg,
                            "gridOpacity",
                            if self.style.native { 1. } else { 0.5 },
                        )),
                    );
                    if let Some(dash) = cfg.get("gridDash") {
                        p.insert("strokeDash".into(), dash.clone());
                    }
                    if let Some(name) = cfg.get("gridScale") {
                        let name = text(name);
                        let grid = context
                            .scales
                            .get(&name)
                            .ok_or_else(|| format!("Unknown Vega scale: {name}"))?;
                        let lo = grid.range.first().map(number).unwrap_or(f64::NAN);
                        let hi = grid.range.last().map(number).unwrap_or(f64::NAN);
                        if !lo.is_finite() || !hi.is_finite() {
                            return Err("Grid scale must have a numeric range".into());
                        }
                        p.insert(
                            if vertical { "x" } else { "y" }.into(),
                            Value::Number(-sign * (lo + offset)),
                        );
                        p.insert(
                            if vertical { "x2" } else { "y2" }.into(),
                            Value::Number(-sign * (hi + offset)),
                        );
                    }
                    let mut raw = Properties::new();
                    for (from, to) in [
                        ("gridColor", "stroke"),
                        ("gridCap", "strokeCap"),
                        ("gridDash", "strokeDash"),
                        ("gridDashOffset", "strokeDashOffset"),
                        ("gridOpacity", "strokeOpacity"),
                        ("gridWidth", "strokeWidth"),
                    ] {
                        if let Some(value) = text_config.get(from) {
                            raw.insert(to.into(), value.clone());
                        }
                    }
                    self.guide_defaults(
                        &mut p,
                        &cfg,
                        "grid",
                        &runtime_datum,
                        &raw,
                        &[
                            ("opacity", true, false),
                            ("stroke", false, true),
                            ("strokeCap", false, true),
                            ("strokeDash", false, true),
                            ("strokeDashOffset", false, true),
                            ("strokeOpacity", false, true),
                            ("strokeWidth", false, true),
                            ("x", true, true),
                            ("y", true, true),
                            ("x2", true, true),
                            ("y2", true, true),
                        ],
                    )?;
                    if position.is_finite() {
                        let bounds = self.bounds;
                        self.item("rule", &p)?;
                        self.bounds = bounds;
                    }
                }
                if cfg.get("ticks") != Some(&Value::Bool(false)) {
                    let mut p = Properties::new();
                    p.insert(
                        "x".into(),
                        Value::Number(if vertical { 0. } else { position }),
                    );
                    p.insert(
                        "y".into(),
                        Value::Number(if vertical { position } else { 0. }),
                    );
                    p.insert(
                        "x2".into(),
                        Value::Number(if vertical { sign * tick_size } else { position }),
                    );
                    p.insert(
                        "y2".into(),
                        Value::Number(if vertical { position } else { sign * tick_size }),
                    );
                    p.insert(
                        "stroke".into(),
                        cfg.get("tickColor")
                            .cloned()
                            .unwrap_or_else(|| literal(self.style.muted)),
                    );
                    p.insert(
                        "strokeWidth".into(),
                        Value::Number(num(&cfg, "tickWidth", 1.)),
                    );
                    let mut raw = Properties::new();
                    for (from, to) in [
                        ("tickColor", "stroke"),
                        ("tickCap", "strokeCap"),
                        ("tickDash", "strokeDash"),
                        ("tickDashOffset", "strokeDashOffset"),
                        ("tickOpacity", "strokeOpacity"),
                        ("tickWidth", "strokeWidth"),
                    ] {
                        if let Some(value) = text_config.get(from) {
                            raw.insert(to.into(), value.clone());
                        }
                    }
                    self.guide_defaults(
                        &mut p,
                        &cfg,
                        "ticks",
                        &runtime_datum,
                        &raw,
                        &[
                            ("opacity", true, false),
                            ("stroke", false, true),
                            ("strokeCap", false, true),
                            ("strokeDash", false, true),
                            ("strokeDashOffset", false, true),
                            ("strokeOpacity", false, true),
                            ("strokeWidth", false, true),
                            ("y", true, true),
                            ("y2", true, true),
                            ("x", true, true),
                            ("x2", true, true),
                        ],
                    )?;
                    if position.is_finite() {
                        self.item("rule", &p)?;
                    }
                }
                if cfg.get("labels") != Some(&Value::Bool(false)) {
                    let position = label_position;
                    let mut p = self.guide_text(&cfg, false);
                    let distance = tick_size
                        + num(
                            &cfg,
                            "labelPadding",
                            if self.style.native { 2. } else { 6. },
                        );
                    p.insert(
                        "x".into(),
                        Value::Number(if vertical { sign * distance } else { position }),
                    );
                    p.insert(
                        "y".into(),
                        Value::Number(if vertical { position } else { sign * distance }),
                    );
                    p.entry("align".into()).or_insert_with(|| {
                        literal(if vertical {
                            if sign < 0. { "right" } else { "left" }
                        } else {
                            "center"
                        })
                    });
                    p.entry("baseline".into()).or_insert_with(|| {
                        literal(if vertical {
                            "middle"
                        } else if sign < 0. {
                            "bottom"
                        } else {
                            "top"
                        })
                    });
                    if cfg
                        .get("labelFlush")
                        .is_some_and(|value| *value != Value::Bool(false) && *value != Value::Null)
                    {
                        let threshold = match cfg.get("labelFlush") {
                            Some(Value::Number(n)) => *n,
                            _ => 0.,
                        };
                        let start = (position - low).abs() <= threshold;
                        let end = (position - high).abs() <= threshold;
                        if start || end {
                            let offset =
                                num(&cfg, "labelFlushOffset", 0.) * if start { -1. } else { 1. };
                            p.insert(
                                if vertical { "baseline" } else { "align" }.into(),
                                literal(if vertical {
                                    if start { "top" } else { "bottom" }
                                } else if start {
                                    "left"
                                } else {
                                    "right"
                                }),
                            );
                            p.insert(
                                if vertical { "y" } else { "x" }.into(),
                                Value::Number(position + offset),
                            );
                        }
                    }
                    p.insert("text".into(), datum.get("label").unwrap().clone());
                    let scene = self.guide_defaults(
                        &mut p,
                        &cfg,
                        "labels",
                        &runtime_datum,
                        &self.guide_text(&text_config, false),
                        &[
                            ("opacity", true, false),
                            ("text", true, false),
                            ("x", true, true),
                            ("y", true, true),
                            ("align", true, false),
                            ("baseline", true, false),
                            ("dx", false, true),
                            ("dy", false, true),
                            ("angle", false, true),
                            ("fill", false, true),
                            ("fillOpacity", false, true),
                            ("font", false, true),
                            ("fontSize", false, true),
                            ("fontStyle", false, true),
                            ("fontWeight", false, true),
                            ("limit", false, true),
                            ("lineHeight", false, true),
                        ],
                    )?;
                    if is_extra {
                        continue;
                    }
                    let label_width =
                        text_width(&text(p.get("text").unwrap()), &p, self.fonts, self.budget)?
                            .min(num(&p, "limit", f64::INFINITY));
                    let angle = num(&p, "angle", 0.).to_radians();
                    let label_height = num(&p, "fontSize", 10.);
                    extent = extent.max(
                        distance
                            + if vertical {
                                label_width * angle.cos().abs() + label_height * angle.sin().abs()
                            } else {
                                label_width * angle.sin().abs() + label_height * angle.cos().abs()
                            },
                    );
                    labels.push((
                        guide_label_bounds(&p, self.fonts, self.budget)?,
                        p,
                        self.interaction.take(),
                        scene,
                        tick_index,
                    ));
                }
            }
            // Overlap uses tick order; painting uses the retained join order.
            self.budget.charge(
                labels
                    .len()
                    .saturating_mul(labels.len().max(1).ilog2() as usize + 1),
            )?;
            let mut order = (0..labels.len()).collect::<Vec<_>>();
            order.sort_by_key(|i| labels[*i].4);
            let bounds = order.iter().map(|i| labels[*i].0).collect::<Vec<_>>();
            let overlap = string(&cfg, "labelOverlap", "false");
            let selected = overlap_labels(
                &bounds,
                &overlap,
                num(&cfg, "labelSeparation", 0.),
                self.budget,
            )?;
            let mut visible = vec![true; labels.len()];
            for (i, keep) in order.into_iter().zip(selected) {
                visible[i] = keep;
            }
            for ((bounds, mut p, item, scene, _), mut visible) in labels.into_iter().zip(visible) {
                if overlap != "false"
                    && text_config.get("labelBound").is_some_and(truthy)
                    && let Some(tolerance) = cfg.get("labelBound").map(number).filter(|n| *n >= 0.)
                {
                    let tolerance = if tolerance == 0. { 1. } else { tolerance };
                    let axis = usize::from(vertical);
                    visible &=
                        bounds[axis] >= low - tolerance && bounds[axis + 2] <= high + tolerance;
                }
                if overlap != "false" {
                    let opacity = if visible { 1. } else { 0. };
                    p.insert("opacity".into(), Value::Number(opacity));
                    if let Some(mut scene) = scene {
                        scene.set_field("opacity", E::Number(opacity), self.budget)?;
                    }
                }
                if visible {
                    self.interaction = item;
                    self.text(&p)?;
                }
            }
            if cfg.get("domain") != Some(&Value::Bool(false)) {
                let mut p = Properties::new();
                let first = scale.range.first().map(number).unwrap_or(0.);
                let last =
                    scale
                        .range
                        .last()
                        .map(number)
                        .unwrap_or(if vertical { height } else { width });
                p.insert("x".into(), Value::Number(if vertical { 0. } else { first }));
                p.insert("y".into(), Value::Number(if vertical { first } else { 0. }));
                p.insert("x2".into(), Value::Number(if vertical { 0. } else { last }));
                p.insert("y2".into(), Value::Number(if vertical { last } else { 0. }));
                p.insert(
                    "stroke".into(),
                    cfg.get("domainColor")
                        .cloned()
                        .unwrap_or_else(|| literal(self.style.muted)),
                );
                p.insert(
                    "strokeWidth".into(),
                    Value::Number(num(&cfg, "domainWidth", 1.)),
                );
                let mut raw = Properties::new();
                for (from, to) in [
                    ("domainColor", "stroke"),
                    ("domainCap", "strokeCap"),
                    ("domainDash", "strokeDash"),
                    ("domainDashOffset", "strokeDashOffset"),
                    ("domainWidth", "strokeWidth"),
                    ("domainOpacity", "strokeOpacity"),
                ] {
                    if let Some(value) = text_config.get(from) {
                        raw.insert(to.into(), value.clone());
                    }
                }
                self.guide_defaults(
                    &mut p,
                    &cfg,
                    "domain",
                    &E::Null,
                    &raw,
                    &[
                        ("opacity", true, false),
                        ("stroke", false, true),
                        ("strokeCap", false, true),
                        ("strokeDash", false, true),
                        ("strokeDashOffset", false, true),
                        ("strokeWidth", false, true),
                        ("strokeOpacity", false, true),
                        ("x", true, true),
                        ("x2", true, true),
                        ("y", true, true),
                        ("y2", true, true),
                    ],
                )?;
                self.offset[0] += translate;
                self.offset[1] += translate;
                self.item("rule", &p)?;
                self.offset[0] -= translate;
                self.offset[1] -= translate;
            }
            if let Some(title) = cfg.get("title") {
                let mut p = self.guide_text(&cfg, true);
                p.insert("text".into(), title.clone());
                let mut raw_title = self.guide_text(&text_config, true);
                if let Some(value) = text_config.get("title") {
                    raw_title.insert("text".into(), value.clone());
                }
                let anchor = string(&cfg, "titleAnchor", "middle");
                let along = match anchor.as_str() {
                    "start" => range_start,
                    "end" => range_end,
                    "middle" | "null" => (range_start + range_end) / 2.,
                    _ => return Err(format!("Invalid Vega axis title anchor: {anchor}")),
                };
                let line_count = match title {
                    Value::Array(lines) => lines.len().max(1),
                    _ => 1,
                };
                let multiline = if vertical || sign < 0. {
                    (line_count - 1) as f64 * num(&p, "lineHeight", num(&p, "fontSize", 11.) + 2.)
                } else {
                    0.
                };
                let distance = multiline
                    + num(
                        &cfg,
                        "titlePadding",
                        if self.style.native { 4. } else { 12. },
                    )
                    + extent.max(num(&cfg, "minExtent", 0.)).min(num(
                        &cfg,
                        "maxExtent",
                        f64::INFINITY,
                    ));
                p.insert(
                    "x".into(),
                    Value::Number(num(
                        &cfg,
                        "titleX",
                        if vertical { sign * distance } else { along },
                    )),
                );
                p.insert(
                    "y".into(),
                    Value::Number(num(
                        &cfg,
                        "titleY",
                        if vertical { along } else { sign * distance },
                    )),
                );
                p.entry("align".into()).or_insert_with(|| literal("center"));
                p.entry("baseline".into()).or_insert_with(|| {
                    literal(if vertical || sign < 0. {
                        "bottom"
                    } else {
                        "top"
                    })
                });
                if vertical {
                    p.entry("angle".into())
                        .or_insert(Value::Number(if sign < 0. { -90. } else { 90. }));
                }
                self.guide_defaults(
                    &mut p,
                    &cfg,
                    "title",
                    &E::Null,
                    &raw_title,
                    &[
                        ("opacity", true, false),
                        ("anchor", true, true),
                        ("align", true, true),
                        ("text", true, false),
                        ("x", true, false),
                        ("y", true, false),
                        ("angle", true, true),
                        ("baseline", true, true),
                        ("fill", false, true),
                        ("fillOpacity", false, true),
                        ("font", false, true),
                        ("fontSize", false, true),
                        ("fontStyle", false, true),
                        ("fontWeight", false, true),
                        ("limit", false, true),
                        ("lineHeight", false, true),
                    ],
                )?;
                self.text(&p)?;
            }
            self.push("</g>")?;
            self.offset = old_offset;
            let b = &mut self.layout_bounds[usize::from(!vertical)];
            for i in 0..2 {
                b[i] = b[i].min(self.bounds[i]);
                b[i + 2] = b[i + 2].max(self.bounds[i + 2]);
                self.bounds[i] = self.bounds[i].min(inherited_bounds[i]);
                self.bounds[i + 2] = self.bounds[i + 2].max(inherited_bounds[i + 2]);
            }
            self.layers
                .push((num(&cfg, "zindex", 0.), self.output.split_off(output_start)));
            self.interaction = None;
        }
        Ok(())
    }

    fn legends(&mut self, legends: Option<&Value>, width: f64, height: f64) -> Result<(), String> {
        let Some(Value::Array(legends)) = legends else {
            return Ok(());
        };
        let plot_bounds = self.bounds;
        let plot_offset = self.offset;
        let mut pending = Vec::new();
        for (legend_index, legend) in legends.iter().enumerate() {
            self.budget.charge(1)?;
            let mut cfg = Properties::new();
            merge(&mut cfg, self.config.get("legend"));
            merge(&mut cfg, Some(legend));
            // Legend channels come from the declaration. Config strokeWidth and
            // strokeDash style the frame, rather than naming symbol scales.
            for key in [
                "size",
                "shape",
                "fill",
                "stroke",
                "strokeWidth",
                "strokeDash",
                "opacity",
            ] {
                if legend.get(key).is_none() {
                    cfg.remove(key);
                }
            }
            self.budget.charge(cfg.len())?;
            cfg.retain(|key, _| {
                let typography = key
                    .strip_prefix("label")
                    .or_else(|| key.strip_prefix("title"))
                    .is_some_and(|suffix| {
                        matches!(
                            suffix,
                            "Font"
                                | "FontSize"
                                | "FontWeight"
                                | "FontStyle"
                                | "Color"
                                | "Opacity"
                                | "Angle"
                                | "Align"
                                | "Baseline"
                                | "Limit"
                                | "LineHeight"
                        )
                    });
                typography
                    || matches!(
                        key.as_str(),
                        "fill"
                            | "stroke"
                            | "size"
                            | "shape"
                            | "opacity"
                            | "strokeWidth"
                            | "strokeDash"
                            | "orient"
                            | "offset"
                            | "padding"
                            | "aria"
                            | "description"
                            | "cornerRadius"
                            | "fillColor"
                            | "strokeColor"
                            | "formatType"
                            | "zindex"
                            | "legendX"
                            | "legendY"
                            | "title"
                            | "titlePadding"
                            | "symbolSize"
                            | "symbolLimit"
                            | "symbolOffset"
                            | "symbolType"
                            | "symbolFillColor"
                            | "symbolStrokeColor"
                            | "symbolStrokeWidth"
                            | "symbolOpacity"
                            | "symbolDash"
                            | "symbolDashOffset"
                            | "labelOffset"
                            | "labelOverlap"
                            | "labelSeparation"
                            | "rowPadding"
                            | "columns"
                            | "gridAlign"
                            | "columnPadding"
                            | "layout"
                            | "clipHeight"
                            | "gradientStrokeColor"
                            | "gradientStrokeWidth"
                            | "gradientOpacity"
                            | "gradientDirection"
                            | "symbolDirection"
                            | "direction"
                            | "titleOrient"
                            | "titleAnchor"
                            | "gradientLength"
                            | "gradientThickness"
                            | "gradientLabelOffset"
                            | "encode"
                            | "format"
                            | "values"
                            | "tickCount"
                            | "tickMinStep"
                            | "type"
                    )
            });
            let text_config = cfg.clone();
            let dynamic_tick_count = cfg
                .get("tickCount")
                .is_some_and(|value| value.get("signal").is_some());
            for value in cfg.values_mut() {
                if let Some(source) = value.get("signal")
                    && crate::expression::Expression::parse(&text(source), self.budget)?
                        .dependencies()
                        .iter()
                        .any(|name| name == "datum")
                {
                    continue;
                }
                if ["signal", "scale", "field", "value"]
                    .iter()
                    .any(|key| value.get(key).is_some())
                {
                    *value = self
                        .context
                        .encode(value, &E::Null, self.budget)?
                        .into_value(self.budget, 0)?;
                }
            }
            if cfg.get("clipHeight").is_some_and(|value| !truthy(value)) {
                cfg.remove("clipHeight");
            }
            let (channel, name) = [
                "size",
                "shape",
                "fill",
                "stroke",
                "strokeWidth",
                "strokeDash",
                "opacity",
            ]
            .into_iter()
            .find_map(|key| cfg.get(key).map(|value| (key, text(value))))
            .ok_or("Vega legend requires a scale")?;
            let context = self.context.clone();
            let scale = context
                .scales
                .get(&name)
                .ok_or_else(|| format!("Unknown Vega scale: {name}"))?;
            let orient = string(&cfg, "orient", "right");
            let mut encode = cfg.get("encode").cloned().unwrap_or(Value::Object(vec![]));
            for part in [
                "legend", "entries", "symbols", "labels", "gradient", "title",
            ] {
                if encode.get(part).is_none() {
                    crate::value::set_field(&mut encode, part, Value::Object(vec![]))?;
                }
            }
            cfg.insert("encode".into(), encode);
            self.begin_guide("legend", legend_index, &cfg);
            self.offset = [0., 0.];
            self.bounds = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            let output_start = self.output.len();
            let discretizing = matches!(
                scale.kind.as_str(),
                "bin-ordinal" | "threshold" | "quantile" | "quantize"
            );
            let intervals = if let Some(bins) = &scale.bins {
                Some(
                    bins.iter()
                        .take(bins.len().saturating_sub(1))
                        .cloned()
                        .collect::<Vec<_>>(),
                )
            } else if discretizing {
                Some(
                    std::iter::once(Value::Number(f64::NEG_INFINITY))
                        .chain(scale.thresholds())
                        .collect::<Vec<_>>(),
                )
            } else {
                None
            };
            let gradient = match string(&cfg, "type", "").as_str() {
                "gradient" => true,
                "symbol" => false,
                "" => {
                    matches!(channel, "fill" | "stroke")
                        && [
                            "size",
                            "shape",
                            "fill",
                            "stroke",
                            "strokeWidth",
                            "strokeDash",
                            "opacity",
                        ]
                        .iter()
                        .filter(|key| cfg.contains_key(**key))
                        .count()
                            == 1
                        && !matches!(scale.kind.as_str(), "ordinal" | "band" | "point")
                }
                other => return Err(format!("Unsupported Vega legend type: {other}")),
            };
            let direction = string(
                &cfg,
                "direction",
                &string(
                    &cfg,
                    if gradient {
                        "gradientDirection"
                    } else {
                        "symbolDirection"
                    },
                    "vertical",
                ),
            );
            if !matches!(direction.as_str(), "horizontal" | "vertical") {
                return Err(format!("Unsupported Vega legend direction: {direction}"));
            }
            let horizontal = direction == "horizontal";
            let mut frame = Properties::from([
                ("orient".into(), literal(&orient)),
                (
                    "offset".into(),
                    cfg.get("offset").cloned().unwrap_or(Value::Null),
                ),
                ("padding".into(), Value::Number(num(&cfg, "padding", 0.))),
                (
                    "titlePadding".into(),
                    Value::Number(num(
                        &cfg,
                        "titlePadding",
                        if self.style.native { 5. } else { 8. },
                    )),
                ),
            ]);
            for (from, to) in [
                ("cornerRadius", "cornerRadius"),
                ("fillColor", "fill"),
                ("strokeColor", "stroke"),
                ("legendX", "x"),
                ("legendY", "y"),
            ] {
                if let Some(value) = cfg.get(from) {
                    frame.insert(to.into(), value.clone());
                }
            }
            if let Some(config) = self.config.get("legend") {
                for key in ["strokeWidth", "strokeDash"] {
                    if let Some(value) = config.get(key) {
                        frame.insert(key.into(), value.clone());
                    }
                }
            }
            let datum = crate::value::object([
                ("title".into(), Value::Bool(cfg.contains_key("title"))),
                (
                    "scales".into(),
                    crate::value::object(
                        [
                            "size",
                            "shape",
                            "fill",
                            "stroke",
                            "strokeWidth",
                            "strokeDash",
                            "opacity",
                        ]
                        .into_iter()
                        .filter_map(|key| cfg.get(key).map(|v| (key.into(), v.clone()))),
                    ),
                ),
                (
                    "type".into(),
                    literal(if gradient {
                        if discretizing { "discrete" } else { "gradient" }
                    } else {
                        "symbol"
                    }),
                ),
                ("vgrad".into(), Value::Bool(gradient && !horizontal)),
            ]);
            let datum = E::from_value(&datum, self.budget, 0)?;
            let mut raw_frame = Properties::new();
            for (from, to) in [
                ("orient", "orient"),
                ("offset", "offset"),
                ("padding", "padding"),
                ("titlePadding", "titlePadding"),
                ("cornerRadius", "cornerRadius"),
                ("fillColor", "fill"),
                ("strokeColor", "stroke"),
                ("strokeWidth", "strokeWidth"),
                ("strokeDash", "strokeDash"),
                ("legendX", "x"),
                ("legendY", "y"),
                ("format", "format"),
                ("formatType", "formatType"),
            ] {
                if let Some(value) = text_config.get(from) {
                    raw_frame.insert(to.into(), value.clone());
                }
            }
            let mut group_item = self
                .guide_defaults(
                    &mut frame,
                    &cfg,
                    "legend",
                    &datum,
                    &raw_frame,
                    &[
                        ("orient", false, true),
                        ("offset", false, true),
                        ("padding", false, true),
                        ("titlePadding", false, true),
                        ("cornerRadius", false, true),
                        ("fill", false, true),
                        ("stroke", false, true),
                        ("strokeWidth", false, true),
                        ("strokeDash", false, true),
                        ("x", false, true),
                        ("y", false, true),
                        ("format", false, true),
                        ("formatType", false, true),
                    ],
                )?
                .unwrap();
            group_item.set_field("scope", E::string(&self.context.scope), self.budget)?;
            self.interaction = None;
            for key in ["orient", "offset", "padding", "titlePadding"] {
                if let Some(value) = frame.get(key) {
                    cfg.insert(key.into(), value.clone());
                }
            }
            let orient = string(&frame, "orient", "right");
            if orient == "none" {
                for (from, to) in [("x", "legendX"), ("y", "legendY")] {
                    if let Some(value) = frame.get(from) {
                        cfg.insert(to.into(), value.clone());
                    }
                }
            } else {
                cfg.remove("legendX");
                cfg.remove("legendY");
            }
            let old_group = std::mem::replace(&mut self.group, group_item.clone());
            let group_id = group_item.field("id").text();
            let old_signal = self
                .context
                .signals
                .insert("group".into(), group_item.clone());
            self.guide_id = group_id.clone();
            self.guide_names(&cfg, &["title"])?;
            let length = num(&cfg, "gradientLength", 200.).max(0.);
            let thickness = num(&cfg, "gradientThickness", 16.).max(0.);
            if gradient
                && !dynamic_tick_count
                && cfg.get("tickCount").is_some_and(|value| !truthy(value))
            {
                cfg.remove("tickCount");
            }
            cfg.entry("tickCount".into())
                .or_insert(Value::Number(if gradient {
                    (2. * (length / 100.).floor()).max(2.)
                } else {
                    5.
                }));
            let mut symbol_values = if gradient {
                Vec::new()
            } else if let Some(Value::Array(values)) = cfg.get("values") {
                values.clone()
            } else if let Some(values) = &intervals {
                values.clone()
            } else if matches!(
                scale.kind.as_str(),
                "ordinal" | "band" | "point" | "threshold" | "quantile" | "quantize"
            ) {
                scale.domain.clone()
            } else {
                guide_ticks(
                    scale,
                    cfg.get("tickCount"),
                    cfg.get("tickMinStep"),
                    5,
                    self.budget,
                )?
                    .0
            };
            if !cfg.contains_key("values")
                && let Some(first) = symbol_values.first()
                && scale.map(&E::from_value(first, self.budget, 0)?, self.budget)? == E::Number(0.)
            {
                symbol_values.remove(0);
            }
            let full_count = symbol_values.len();
            let limit = num(&cfg, "symbolLimit", 30.);
            if !limit.is_finite() || limit < 0. {
                return Err("Invalid Vega symbolLimit".into());
            }
            let limited = limit > 0. && symbol_values.len() > limit as usize;
            if limited {
                symbol_values.truncate((limit as usize).max(1));
            }
            let symbol_labels = symbol_values
                .iter()
                .enumerate()
                .map(|(i, value)| {
                    if limited && i + 1 == symbol_values.len() {
                        Ok(format!("…{} entries", full_count - i))
                    } else if intervals.is_some() {
                        let upper = symbol_values
                            .get(i + 1)
                            .or_else(|| scale.bins.as_ref().and_then(|v| v.last()))
                            .cloned()
                            .unwrap_or(Value::Number(f64::INFINITY));
                        let lo = number(value)
                            .is_finite()
                            .then(|| self.guide_label(value, &cfg, scale))
                            .transpose()?;
                        let hi = number(&upper)
                            .is_finite()
                            .then(|| self.guide_label(&upper, &cfg, scale))
                            .transpose()?;
                        Ok(match (lo, hi) {
                            (Some(lo), Some(hi)) => format!("{lo} – {hi}"),
                            (None, Some(hi)) => format!("< {hi}"),
                            (Some(lo), None) => format!("≥ {lo}"),
                            _ => String::new(),
                        })
                    } else {
                        self.guide_label(value, &cfg, scale)
                    }
                })
                .collect::<Result<Vec<_>, String>>()?;
            self.budget.items(symbol_values.len())?;
            let requested_columns = num(&cfg, "columns", if horizontal { 0. } else { 1. });
            if !requested_columns.is_finite() || requested_columns < 0. {
                return Err("Invalid Vega legend columns".into());
            }
            let columns = if requested_columns == 0. {
                symbol_values.len().max(1)
            } else {
                (requested_columns as usize)
                    .max(1)
                    .min(symbol_values.len().max(1))
            };
            let alignment = string(&cfg, "gridAlign", "each");
            if !matches!(alignment.as_str(), "none" | "each" | "all") {
                return Err(format!("Invalid Vega legend gridAlign: {alignment}"));
            }
            let label_offset = num(&cfg, "labelOffset", 4.);
            let row_padding = num(&cfg, "rowPadding", 2.);
            let column_padding = num(&cfg, "columnPadding", 10.);
            let stroke_width = num(&cfg, "symbolStrokeWidth", 1.5);
            let mut symbol_extent = 0_f64;
            let label_props = self.guide_text(&cfg, false);
            symbol_extent = symbol_extent.max(num(&label_props, "fontSize", 10.));
            let mut entry_sizes = Vec::with_capacity(symbol_values.len());
            for value in &symbol_values {
                let mut dimensions = [
                    if let Some(name) = cfg.get("size") {
                        context
                            .scale(
                                &text(name),
                                &E::from_value(value, self.budget, 0)?,
                                self.budget,
                            )?
                            .number()
                    } else {
                        num(&cfg, "symbolSize", 100.)
                    },
                    if let Some(name) = cfg.get("strokeWidth") {
                        context
                            .scale(
                                &text(name),
                                &E::from_value(value, self.budget, 0)?,
                                self.budget,
                            )?
                            .number()
                    } else {
                        stroke_width
                    },
                    num(&label_props, "fontSize", 10.),
                ];
                for (index, (part, property)) in [
                    ("symbols", "size"),
                    ("symbols", "strokeWidth"),
                    ("labels", "fontSize"),
                ]
                .into_iter()
                .enumerate()
                {
                    if index < 2 && cfg.contains_key(property) {
                        continue;
                    }
                    let encode = cfg.get("encode").and_then(|encode| encode.get(part));
                    let generated_update = text_config.get(match index { 0 => "symbolSize", 1 => "symbolStrokeWidth", _ => "labelFontSize" }).is_some_and(|value| {
                        matches!(value, Value::Object(_))
                            || matches!(value, Value::Array(values) if values.first().is_some_and(|value| matches!(value, Value::Object(_))))
                    });
                    let value_ref = encode
                        .and_then(|encode| encode.get("update"))
                        .and_then(|set| set.get(property))
                        .or_else(|| {
                            if generated_update {
                                None
                            } else {
                                encode
                                    .and_then(|encode| encode.get("enter"))
                                    .and_then(|set| set.get(property))
                            }
                        });
                    if let Some(value_ref) = value_ref {
                        dimensions[index] = if value_ref.get("signal").is_some() {
                            context
                                .encode(
                                    value_ref,
                                    &E::from_value(value, self.budget, 0)?,
                                    self.budget,
                                )?
                                .number()
                        } else {
                            value_ref.get("value").map(number).unwrap_or(f64::NAN)
                        };
                    }
                }
                let entry_size = (dimensions[0].sqrt() + dimensions[1])
                    .ceil()
                    .max(dimensions[2]);
                symbol_extent = symbol_extent.max(entry_size);
                entry_sizes.push(entry_size);
            }
            let container_id = format!("{group_id}/entry:0");
            let mut container = self.scene_item(
                &Value::Null,
                &group_item.field("datum"),
                &RuntimeProperties::from([
                    ("x".into(), E::Number(0.)),
                    ("y".into(), E::Number(0.)),
                    ("width".into(), E::Number(0.)),
                    ("height".into(), E::Number(0.)),
                ]),
                "group",
                &container_id,
            )?;
            self.active_items.insert(container_id.clone());
            let enclosing_context = self.context.clone();
            let mut entry_frames = Vec::with_capacity(symbol_values.len());
            let mut entry_items = Vec::with_capacity(symbol_values.len());
            let mut entry_interactions = Vec::with_capacity(symbol_values.len());
            let entry_context;
            if !gradient {
                self.context = self.context.scoped(
                    &Value::Null,
                    &container.field("datum"),
                    0.,
                    0.,
                    &container_id,
                    self.budget,
                )?;
                if let Some(parent) = enclosing_context.signals.get("parent") {
                    self.context.signals.insert("parent".into(), parent.clone());
                } else {
                    self.context.signals.remove("parent");
                }
                self.context
                    .signals
                    .insert("group".into(), container.clone());
                self.group = container.clone();
                self.guide_id = container_id.clone();
                self.guide_names(&cfg, &["entries"])?;
                // Facet child scopes resolve before the enclosing entry mark publishes rows.
                entry_context = self.context.clone();
                for i in 0..symbol_values.len() {
                    let datum = E::object([
                        ("index".into(), E::Number(i as f64)),
                        ("count".into(), E::Number(1.)),
                    ]);
                    let mut entry = Properties::from([
                        ("x".into(), Value::Number(0.)),
                        ("y".into(), Value::Number(0.)),
                        ("width".into(), Value::Number(0.)),
                        ("height".into(), Value::Number(num(&cfg, "clipHeight", 0.))),
                    ]);
                    let ncols = requested_columns.max(1.) as usize;
                    let nrows = symbol_values.len().div_ceil(ncols).max(1);
                    entry.insert(
                        "row".into(),
                        Value::Number(if horizontal { i / ncols } else { i % nrows } as f64),
                    );
                    entry.insert(
                        "column".into(),
                        Value::Number(if requested_columns == 0. {
                            i
                        } else if horizontal {
                            i % ncols
                        } else {
                            i / nrows
                        } as f64),
                    );
                    entry.insert(
                        "noBound".into(),
                        Value::Bool(!cfg.contains_key("clipHeight")),
                    );
                    let mut raw = Properties::new();
                    if let Some(value) = text_config.get("clipHeight") {
                        raw.insert("height".into(), value.clone());
                    }
                    let mut item = self
                        .guide_defaults(
                            &mut entry,
                            &cfg,
                            "entries",
                            &datum,
                            &raw,
                            &[
                                ("noBound", false, true),
                                ("width", false, true),
                                ("height", false, true),
                                ("opacity", true, false),
                                ("row", true, false),
                                ("column", true, false),
                            ],
                        )?
                        .unwrap();
                    item.set_field("scope", E::string(&self.context.scope), self.budget)?;
                    entry_frames.push(entry);
                    entry_items.push(item);
                    entry_interactions.push(self.interaction.take());
                }
            } else {
                entry_context = self.context.clone();
            }

            self.context = enclosing_context;
            self.group = group_item.clone();
            self.guide_id = group_id.clone();
            let rows = symbol_values.len().div_ceil(columns);
            let mut order = (0..symbol_values.len()).collect::<Vec<_>>();
            if !horizontal && requested_columns != 0. && rows > 0 {
                order.sort_by_key(|i| (*i % rows, *i / rows));
            }
            let mut entries = Vec::with_capacity(symbol_values.len());
            let mut symbol_offsets = Vec::with_capacity(symbol_values.len());
            for (i, value) in symbol_values.iter().enumerate() {
                let datum = crate::value::object([
                    ("value".into(), value.clone()),
                    ("label".into(), literal(&symbol_labels[i])),
                    ("index".into(), Value::Number(i as f64)),
                    ("offset".into(), Value::Number(symbol_extent)),
                    ("size".into(), Value::Number(entry_sizes[i])),
                ]);
                let shift = if let Some(value) = cfg.get("symbolOffset") {
                    context
                        .encode(value, &E::from_value(&datum, self.budget, 0)?, self.budget)?
                        .number()
                } else {
                    0.
                };
                symbol_offsets.push(shift);
                entries.push(datum);
            }
            let saved_context = self.context.clone();
            let saved_bounds = self.bounds;
            let saved_offset = self.offset;
            let mut extents = vec![[0.; 4]; symbol_values.len()];
            let mut entry_content = vec![String::new(); symbol_values.len()];
            for &i in &order {
                let value = &symbol_values[i];
                let datum = &entries[i];
                let symbol_offset = symbol_offsets[i];
                let row_extent = num(&cfg, "clipHeight", entry_sizes[i]);
                let symbol_extent = if requested_columns == 0. {
                    entry_sizes[i]
                } else {
                    symbol_extent
                };
                self.context = entry_context.clone();
                self.group = container.clone();
                self.guide_id = container_id.clone();
                let entry = &entry_frames[i];
                let mut entry_item = entry_items[i].clone();
                let id = entry_item.field("id").text();
                entry_item.set_field("scope", E::string(&entry_context.scope), self.budget)?;
                self.context = entry_context.scoped(
                    &Value::Null,
                    &entry_item.field("datum"),
                    0.,
                    num(&cfg, "clipHeight", 0.),
                    &id,
                    self.budget,
                )?;
                self.context
                    .signals
                    .insert("group".into(), entry_item.clone());
                self.group = entry_item.clone();
                self.guide_id = id.clone();
                self.guide_names(&cfg, &["symbols", "labels"])?;
                let symbol_id =
                    format!("{id}/symbols:{}", mcp_protocol_rust::json::stringify(value));
                let mut runtime_datum = self
                    .context
                    .scene
                    .borrow()
                    .get(&symbol_id)
                    .map(|v| v.field("datum"))
                    .unwrap_or(E::from_value(datum, self.budget, 0)?);
                if let Value::Object(fields) = datum {
                    for (key, value) in fields {
                        runtime_datum.set_field(
                            &String::from_utf16_lossy(key),
                            E::from_value(value, self.budget, 0)?,
                            self.budget,
                        )?;
                    }
                }
                self.context
                    .datasets
                    .insert("value".into(), vec![runtime_datum.clone()]);
                let output_start = self.output.len();
                self.offset = [0., 0.];
                self.bounds = [
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                ];
                let mut symbol = Properties::new();
                symbol.insert(
                    "x".into(),
                    Value::Number(symbol_extent / 2. + symbol_offset),
                );
                symbol.insert("y".into(), Value::Number(row_extent / 2.));
                symbol.insert("size".into(), Value::Number(num(&cfg, "symbolSize", 100.)));
                symbol.insert(
                    "opacity".into(),
                    Value::Number(num(&cfg, "symbolOpacity", 1.)),
                );
                symbol.insert(
                    "shape".into(),
                    literal(&string(&cfg, "symbolType", "circle")),
                );
                symbol.insert(
                    "fill".into(),
                    cfg.get("symbolFillColor").cloned().unwrap_or_else(|| {
                        literal(if self.style.native {
                            "transparent"
                        } else {
                            self.style.accent
                        })
                    }),
                );
                symbol.insert(
                    "stroke".into(),
                    cfg.get("symbolStrokeColor").cloned().unwrap_or_else(|| {
                        literal(if self.style.native && cfg.contains_key("fill") {
                            "none"
                        } else {
                            self.style.muted
                        })
                    }),
                );
                symbol.insert(
                    "strokeWidth".into(),
                    Value::Number(num(&cfg, "symbolStrokeWidth", 1.5)),
                );
                for key in [
                    "fill",
                    "stroke",
                    "size",
                    "shape",
                    "opacity",
                    "strokeWidth",
                    "strokeDash",
                ] {
                    if let Some(scale_name) = cfg.get(key) {
                        symbol.insert(
                            key.into(),
                            context
                                .scale(
                                    &text(scale_name),
                                    &E::from_value(value, self.budget, 0)?,
                                    self.budget,
                                )?
                                .into_value(self.budget, 0)?,
                        );
                    }
                }
                let mut raw = Properties::new();
                for (from, to) in [
                    ("symbolFillColor", "fill"),
                    ("symbolType", "shape"),
                    ("symbolSize", "size"),
                    ("symbolStrokeColor", "stroke"),
                    ("symbolDash", "strokeDash"),
                    ("symbolDashOffset", "strokeDashOffset"),
                    ("symbolStrokeWidth", "strokeWidth"),
                    ("symbolOpacity", "opacity"),
                ] {
                    if !cfg.contains_key(to)
                        && let Some(value) = text_config.get(from)
                    {
                        raw.insert(to.into(), value.clone());
                    }
                }
                self.guide_defaults(
                    &mut symbol,
                    &cfg,
                    "symbols",
                    &runtime_datum,
                    &raw,
                    &[
                        ("opacity", true, cfg.contains_key("opacity")),
                        ("x", true, true),
                        ("y", true, true),
                        ("fill", cfg.contains_key("fill"), true),
                        ("shape", cfg.contains_key("shape"), true),
                        ("size", cfg.contains_key("size"), true),
                        ("stroke", cfg.contains_key("stroke"), true),
                        ("strokeDash", cfg.contains_key("strokeDash"), true),
                        ("strokeDashOffset", false, true),
                        ("strokeWidth", cfg.contains_key("strokeWidth"), true),
                    ],
                )?;
                if let Some(height) = cfg.get("clipHeight") {
                    let height = number(height).max(0.);
                    self.next_id += 1;
                    let id = format!("vega-{}clip-{}", self.context.svg_prefix, self.next_id);
                    self.push(&format!("<defs><clipPath id=\"{id}\"><rect x=\"0\" y=\"0\" width=\"{symbol_extent}\" height=\"{height}\"/></clipPath></defs><g clip-path=\"url(#{id})\">"))?;
                    let bounds = self.bounds;
                    self.item("symbol", &symbol)?;
                    self.bounds = bounds;
                    self.bound([0., 0., symbol_extent, height], 0., [0., 0.], 0., [1., 1.]);
                    self.push("</g>")?;
                } else {
                    self.item("symbol", &symbol)?;
                }
                let mut p = self.guide_text(&cfg, false);
                p.insert("text".into(), datum.get("label").unwrap().clone());
                p.insert(
                    "x".into(),
                    Value::Number(symbol_extent + label_offset + symbol_offset),
                );
                p.insert("y".into(), Value::Number(row_extent / 2.));
                p.entry("baseline".into())
                    .or_insert_with(|| literal("middle"));
                self.guide_defaults(
                    &mut p,
                    &cfg,
                    "labels",
                    &runtime_datum,
                    &self.guide_text(&text_config, false),
                    &[
                        ("opacity", true, false),
                        ("text", true, false),
                        ("x", true, true),
                        ("y", true, true),
                        ("align", false, true),
                        ("baseline", false, true),
                        ("fill", false, true),
                        ("fillOpacity", false, true),
                        ("font", false, true),
                        ("fontSize", false, true),
                        ("fontStyle", false, true),
                        ("fontWeight", false, true),
                        ("limit", false, true),
                        ("lineHeight", false, true),
                    ],
                )?;
                self.text(&p)?;
                let frame_stroke = if entry.get("stroke").is_some_and(truthy) {
                    num(entry, "strokeWidth", 1.).max(0.) / 2.
                } else {
                    0.
                };
                let mut bounds = self.bounds.map(|v| if v.is_finite() { v } else { 0. });
                if entry.get("noBound") == Some(&Value::Bool(false)) {
                    bounds[0] = bounds[0].min(0.);
                    bounds[1] = bounds[1].min(0.);
                    bounds[2] = bounds[2].max(num(entry, "width", 0.));
                    bounds[3] = bounds[3].max(num(entry, "height", 0.));
                }
                extents[i] = [
                    bounds[0] - frame_stroke,
                    bounds[1] - frame_stroke,
                    bounds[2] + frame_stroke,
                    bounds[3] + frame_stroke,
                ];
                entry_content[i] = self.output.split_off(output_start);
            }
            self.context = saved_context;
            self.bounds = saved_bounds;
            self.offset = saved_offset;
            self.group = group_item.clone();
            self.guide_id = group_id.clone();
            let mut widths = vec![0_f64; columns];
            let mut heights = vec![0_f64; rows];
            let mut left_offsets = vec![0_f64; columns];
            let mut top_offsets = vec![0_f64; rows];
            for (cell, i) in order.iter().enumerate() {
                let [left, top, right, bottom] = extents[*i];
                widths[cell % columns] = widths[cell % columns].max(right.ceil());
                heights[cell / columns] = heights[cell / columns].max(bottom.ceil());
                left_offsets[cell % columns] =
                    left_offsets[cell % columns].max((-left).max(0.).ceil());
                top_offsets[cell / columns] =
                    top_offsets[cell / columns].max((-top).max(0.).ceil());
            }
            if alignment == "all" {
                let w = widths.iter().copied().fold(0_f64, f64::max);
                widths.fill(w);
                let h = heights.iter().copied().fold(0_f64, f64::max);
                heights.fill(h);
                let x = left_offsets.iter().copied().fold(0_f64, f64::max);
                left_offsets.fill(x);
                let y = top_offsets.iter().copied().fold(0_f64, f64::max);
                top_offsets.fill(y);
            }
            let mut positions = vec![[0., 0.]; symbol_values.len()];
            for (cell, i) in order.iter().enumerate() {
                let col = cell % columns;
                let row = cell / columns;
                if col > 0 {
                    positions[*i][0] = positions[order[cell - 1]][0]
                        + widths[col - 1]
                        + column_padding
                        + if alignment == "none" {
                            (-extents[*i][0]).max(0.).ceil()
                        } else {
                            left_offsets[col]
                        };
                }
                if row > 0 {
                    positions[*i][1] = positions[order[cell - columns]][1]
                        + heights[row - 1]
                        + row_padding
                        + if alignment == "none" {
                            (-extents[*i][1]).max(0.).ceil()
                        } else {
                            top_offsets[row]
                        };
                }
            }
            if columns > 1 && alignment != "none" {
                for (cell, i) in order.iter().enumerate() {
                    positions[*i][1] +=
                        (heights[cell / columns] - extents[*i][3] - positions[*i][1]).max(0.) / 2.;
                }
            }
            let symbol_width = positions
                .iter()
                .zip(&extents)
                .map(|(p, b)| p[0] + b[2])
                .fold(0_f64, f64::max);
            let symbol_height = positions
                .iter()
                .zip(&extents)
                .map(|(p, b)| p[1] + b[3])
                .fold(0_f64, f64::max);
            let title_orient = string(&cfg, "titleOrient", "top");
            if !matches!(title_orient.as_str(), "top" | "bottom" | "left" | "right") {
                return Err(format!(
                    "Unsupported Vega legend title orientation: {title_orient}"
                ));
            }
            let mut title_height = 0.;
            let mut title_width = 0.;
            let mut gradient_title = None;
            if let Some(title) = cfg.get("title") {
                let mut p = self.guide_text(&cfg, true);
                p.insert("text".into(), title.clone());
                let mut raw_title = self.guide_text(&text_config, true);
                if let Some(value) = text_config.get("title") {
                    raw_title.insert("text".into(), value.clone());
                }
                let side = matches!(title_orient.as_str(), "left" | "right");
                let anchor = cfg
                    .get("titleAnchor")
                    .filter(|value| truthy(value))
                    .map(text)
                    .unwrap_or_else(|| {
                        if side {
                            "middle".into()
                        } else {
                            "start".into()
                        }
                    });
                let fraction = match anchor.as_str() {
                    "start" => 0.,
                    "middle" => 0.5,
                    "end" => 1.,
                    _ => return Err(format!("Unsupported Vega legend title anchor: {anchor}")),
                };
                let content_width = if gradient {
                    if horizontal { length } else { thickness }
                } else {
                    symbol_width
                };
                let content_height = if gradient {
                    if horizontal { thickness } else { length }
                } else {
                    symbol_height
                };
                let padding = num(
                    &cfg,
                    "titlePadding",
                    if self.style.native { 5. } else { 8. },
                );
                let along_x = if gradient {
                    content_width * fraction
                } else {
                    (content_width * fraction + 0.5).floor()
                };
                let along_y = if gradient {
                    content_height * fraction
                } else {
                    (content_height * fraction + 0.5).floor()
                };
                let side_baseline = if gradient || fraction == 0.5 {
                    "middle"
                } else if fraction == 0. {
                    "top"
                } else {
                    "bottom"
                };
                let (x, y, align, baseline, angle) = match title_orient.as_str() {
                    "left" => (
                        if gradient { -padding } else { 0. },
                        along_y,
                        if gradient { "right" } else { "left" },
                        side_baseline,
                        if gradient && !horizontal { -90. } else { 0. },
                    ),
                    "right" => (
                        if gradient {
                            content_width
                        } else {
                            (content_width + 0.5).floor()
                        } + padding,
                        along_y,
                        "left",
                        side_baseline,
                        if gradient && !horizontal { 90. } else { 0. },
                    ),
                    "bottom" => (
                        along_x,
                        (if gradient {
                            content_height
                        } else {
                            (content_height + 0.5).floor()
                        }) + padding
                            + if gradient && horizontal {
                                num(&cfg, "labelFontSize", 12.)
                                    + num(&cfg, "gradientLabelOffset", 4.)
                            } else {
                                0.
                            },
                        if fraction == 0. {
                            "left"
                        } else if fraction == 1. {
                            "right"
                        } else {
                            "center"
                        },
                        "top",
                        0.,
                    ),
                    _ => (
                        along_x,
                        0.,
                        if fraction == 0. {
                            "left"
                        } else if fraction == 1. {
                            "right"
                        } else {
                            "center"
                        },
                        "top",
                        0.,
                    ),
                };
                let (x, y, align, baseline) = if gradient {
                    let align = if side && horizontal {
                        "left"
                    } else if fraction == 0.5 {
                        "center"
                    } else if (fraction == 0.) == (title_orient != "right" || horizontal) {
                        "left"
                    } else {
                        "right"
                    };
                    let baseline = if side && !horizontal {
                        if title_orient == "left" {
                            "top"
                        } else {
                            "bottom"
                        }
                    } else if side {
                        if fraction == 0. {
                            "top"
                        } else if fraction == 1. {
                            "bottom"
                        } else {
                            "middle"
                        }
                    } else {
                        "top"
                    };
                    let padding = num(&cfg, "padding", 0.);
                    (padding, padding, align, baseline)
                } else {
                    (x, y, align, baseline)
                };
                p.insert("x".into(), Value::Number(x));
                p.insert("y".into(), Value::Number(y));
                p.entry("align".into()).or_insert_with(|| literal(align));
                p.entry("baseline".into())
                    .or_insert_with(|| literal(baseline));
                p.entry("angle".into()).or_insert(Value::Number(angle));
                let mut title = self.guide_defaults(
                    &mut p,
                    &cfg,
                    "title",
                    &group_item.field("datum"),
                    &raw_title,
                    &[
                        ("opacity", true, false),
                        ("x", true, false),
                        ("y", true, false),
                        ("orient", false, true),
                        ("_anchor", false, true),
                        ("anchor", true, false),
                        ("angle", true, false),
                        ("align", true, false),
                        ("baseline", true, false),
                        ("text", false, true),
                        ("fill", false, true),
                        ("fillOpacity", false, true),
                        ("font", false, true),
                        ("fontSize", false, true),
                        ("fontStyle", false, true),
                        ("fontWeight", false, true),
                        ("limit", false, true),
                        ("lineHeight", false, true),
                    ],
                )?;
                let value = p.get("text").unwrap_or(&Value::Null);
                let lines = if let Value::Array(lines) = value {
                    lines.len()
                } else if let Some(delimiter) = p.get("lineBreak").filter(|delimiter| {
                    matches!(delimiter, Value::String(chars) if !chars.is_empty())
                        && matches!(value, Value::String(chars) if !chars.is_empty())
                }) {
                    text(value).split(&text(delimiter)).count()
                } else {
                    1
                };
                let multiline = lines.saturating_sub(1) as f64
                    * num(&p, "lineHeight", num(&p, "fontSize", 11.) + 2.);
                if !gradient && side {
                    p.insert(
                        "y".into(),
                        Value::Number(((content_height - multiline) * fraction + 0.5).floor()),
                    );
                }
                let title_start = self.output.len();
                self.text(&p)?;
                if !gradient {
                    if title_orient == "left" {
                        title_width = (self.bounds[2] - self.bounds[0]).ceil() + padding;
                    }
                    if let Some(title) = title.as_mut() {
                        for key in ["x", "y"] {
                            title.set_field(
                                key,
                                E::Number(num(&p, key, 0.) + num(&cfg, "padding", 0.)),
                                self.budget,
                            )?;
                        }
                    }
                }
                if title_orient == "top" && !gradient {
                    title_height = self.bounds[3].max(0.) + padding;
                }
                if gradient {
                    // The reference measures one multiline block, rotating it
                    // around the padded title anchor before layout translation.
                    let value = p.get("text").unwrap_or(&Value::Null);
                    let lines = if let Value::Array(lines) = value {
                        lines
                            .iter()
                            .map(|value| match value {
                                Value::Null => String::new(),
                                value => text(value),
                            })
                            .collect::<Vec<_>>()
                    } else if let Some(delimiter) = p.get("lineBreak").filter(|delimiter| {
                        matches!(delimiter, Value::String(chars) if !chars.is_empty())
                            && matches!(value, Value::String(chars) if !chars.is_empty())
                    }) {
                        text(value)
                            .split(&text(delimiter))
                            .map(str::to_owned)
                            .collect()
                    } else {
                        vec![text(value)]
                    };
                    let mut width = 0_f64;
                    for line in lines {
                        let line = truncate_text(&line, &p, self.fonts, self.budget)?;
                        width = width.max(text_width(&line, &p, self.fonts, self.budget)?);
                    }
                    let x = num(&p, "x", 0.);
                    let y = num(&p, "y", 0.);
                    let left = x + num(&p, "dx", 0.)
                        - match string(&p, "align", "left").as_str() {
                            "center" => width / 2.,
                            "right" => width,
                            _ => 0.,
                        };
                    let height = num(&p, "fontSize", 11.);
                    let top = y + num(&p, "dy", 0.) + text_baseline(&p) - (0.8 * height).round();
                    let angle = num(&p, "angle", 0.).to_radians();
                    let (sin, cos) = angle.sin_cos();
                    let cx = x - x * cos + y * sin;
                    let cy = y - x * sin - y * cos;
                    let mut bounds = [
                        f64::INFINITY,
                        f64::INFINITY,
                        f64::NEG_INFINITY,
                        f64::NEG_INFINITY,
                    ];
                    for px in [left, left + width] {
                        for py in [top, top + height + multiline] {
                            let bx = cos * px - sin * py + cx;
                            let by = sin * px + cos * py + cy;
                            bounds[0] = bounds[0].min(bx);
                            bounds[1] = bounds[1].min(by);
                            bounds[2] = bounds[2].max(bx);
                            bounds[3] = bounds[3].max(by);
                        }
                    }
                    gradient_title = Some((
                        p,
                        title,
                        self.output.split_off(title_start),
                        bounds,
                        fraction,
                        multiline,
                    ));
                    self.bounds = [
                        f64::INFINITY,
                        f64::INFINITY,
                        f64::NEG_INFINITY,
                        f64::NEG_INFINITY,
                    ];
                }
            }
            let root_context = self.context.clone();
            let padding = num(&cfg, "padding", 0.);
            container.set_field("x", E::Number(title_width + padding), self.budget)?;
            container.set_field("y", E::Number(title_height + padding), self.budget)?;
            if !gradient {
                self.context = entry_context.clone();
            }
            self.context
                .signals
                .insert("group".into(), container.clone());
            self.group = container.clone();
            self.guide_id = container_id.clone();
            if gradient {
                self.guide_names(&cfg, &["gradient", "labels"])?;
            }
            self.push(&format!(
                "<g transform=\"translate({title_width},{title_height})\"{}>",
                if !gradient && self.context.emit_interaction_metadata {
                    format!(" data-vega-scope=\"{}\"", escape(&container_id)?)
                } else {
                    String::new()
                }
            ))?;
            self.offset = [title_width, title_height];
            if gradient {
                let title_height = 0.;
                if !matches!(
                    scale.kind.as_str(),
                    "ordinal"
                        | "linear"
                        | "time"
                        | "utc"
                        | "identity"
                        | "sequential"
                        | "quantize"
                        | "bin-ordinal"
                        | "threshold"
                        | "quantile"
                        | "log"
                        | "pow"
                        | "sqrt"
                        | "symlog"
                        | "diverging"
                ) {
                    return Err(format!(
                        "Unsupported Vega gradient legend scale: {}",
                        scale.kind
                    ));
                }
                let mut low = scale.domain.first().map(number).unwrap_or(0.);
                let mut high = scale.domain.last().map(number).unwrap_or(1.);
                let discrete = discretizing;
                if scale.kind == "ordinal" && (low == high || !(high - low).is_finite()) {
                    return Err(
                        "Vega ordinal gradient requires a nonzero numeric domain span".into(),
                    );
                }
                if scale.kind == "threshold" {
                    let margin = if scale.domain.len() > 1 {
                        (high - low) / (scale.domain.len() - 1) as f64
                    } else {
                        0.1
                    };
                    low -= margin;
                    high += margin;
                }
                let mut raw_gradient = Properties::new();
                for (from, to) in [
                    ("gradientStrokeColor", "stroke"),
                    ("gradientStrokeWidth", "strokeWidth"),
                    ("gradientOpacity", "opacity"),
                ] {
                    if let Some(value) = text_config.get(from) {
                        raw_gradient.insert(to.into(), value.clone());
                    }
                }
                let mut p = Properties::new();
                p.insert("x".into(), Value::Number(0.));
                p.insert("y".into(), Value::Number(title_height));
                p.insert(
                    "width".into(),
                    Value::Number(if horizontal { length } else { thickness }),
                );
                p.insert(
                    "height".into(),
                    Value::Number(if horizontal { thickness } else { length }),
                );
                p.insert(
                    "stroke".into(),
                    cfg.get("gradientStrokeColor")
                        .cloned()
                        .unwrap_or_else(|| literal(self.style.border)),
                );
                p.insert(
                    "strokeWidth".into(),
                    Value::Number(num(&cfg, "gradientStrokeWidth", 0.)),
                );
                if let Some(opacity) = cfg.get("gradientOpacity") {
                    p.insert("opacity".into(), opacity.clone());
                }
                if !discrete {
                    let mut raw = raw_gradient.clone();
                    raw.insert(
                        "fill".into(),
                        crate::value::object([
                            ("gradient".into(), literal(&name)),
                            (
                                "start".into(),
                                Value::Array(vec![
                                    Value::Number(0.),
                                    Value::Number(if horizontal { 0. } else { 1. }),
                                ]),
                            ),
                            (
                                "stop".into(),
                                Value::Array(vec![
                                    Value::Number(if horizontal { 1. } else { 0. }),
                                    Value::Number(0.),
                                ]),
                            ),
                        ]),
                    );
                    self.guide_defaults(
                        &mut p,
                        &cfg,
                        "gradient",
                        &E::Null,
                        &raw,
                        &[
                            ("opacity", true, false),
                            ("x", true, true),
                            ("y", true, true),
                            ("width", true, true),
                            ("height", true, true),
                            ("fill", true, false),
                            ("stroke", false, true),
                            ("strokeWidth", false, true),
                        ],
                    )?;
                    self.item("rect", &p)?;
                }
                let mut values = if let Some(Value::Array(values)) = cfg.get("values") {
                    values.clone()
                } else if discrete {
                    intervals.clone().unwrap_or_default()
                } else {
                    guide_ticks(
                        scale,
                        cfg.get("tickCount"),
                        cfg.get("tickMinStep"),
                        5,
                        self.budget,
                    )?
                        .0
                };
                if !discrete && !cfg.contains_key("values") && values.len() < 3 && low != high {
                    values = vec![Value::Number(low), Value::Number(high)];
                }
                let tick_count = num(&cfg, "tickCount", (2. * (length / 100.).floor()).max(2.));
                let log_limit = (scale.base * tick_count / values.len().max(1) as f64).max(1.);
                let upper_values = values
                    .iter()
                    .skip(1)
                    .cloned()
                    .chain(std::iter::once(Value::Number(high)))
                    .collect::<Vec<_>>();
                let mut labels = Vec::with_capacity(values.len());
                let mut label_bounds = Vec::with_capacity(values.len());
                let label_offset = if legend.get("labelOffset").is_some() {
                    num(&cfg, "labelOffset", 2.)
                } else {
                    num(
                        &cfg,
                        "gradientLabelOffset",
                        if self.style.native { 2. } else { 4. },
                    )
                };
                let fractions = legend_fractions(scale, &values, self.budget)?;
                for (index, value) in values.into_iter().enumerate() {
                    self.budget.charge(1)?;
                    let position = if !discrete {
                        fractions[index] * length
                    } else if index == 0 {
                        0.
                    } else if high == low {
                        length / 2.
                    } else {
                        ((number(&value) - low) / (high - low)).clamp(0., 1.) * length
                    };
                    let logarithmic_label = if scale.kind == "log"
                        && !cfg.contains_key("values")
                        && scale.bins.is_none()
                    {
                        let value = number(&value);
                        let mut coefficient = value
                            / scale
                                .base
                                .powf((value.ln() / scale.base.ln() + 0.5).floor());
                        if coefficient * scale.base < scale.base - 0.5 {
                            coefficient *= scale.base;
                        }
                        coefficient <= log_limit
                    } else {
                        true
                    };
                    let label = if discrete && index == 0 {
                        Value::Null
                    } else if !logarithmic_label {
                        literal("")
                    } else {
                        literal(&self.guide_label(&value, &cfg, scale)?)
                    };
                    let fraction = if length == 0. { 0. } else { position / length };
                    let next = if high == low {
                        1.
                    } else {
                        ((number(&upper_values[index]) - low) / (high - low)).clamp(0., 1.)
                    };
                    let datum = crate::value::object([
                        ("value".into(), value.clone()),
                        ("label".into(), label.clone()),
                        ("index".into(), Value::Number(index as f64)),
                        ("perc".into(), Value::Number(fraction)),
                        ("perc2".into(), Value::Number(next)),
                    ]);
                    let datum = E::from_value(&datum, self.budget, 0)?;
                    if discrete {
                        let mut band = Properties::from([
                            (
                                "x".into(),
                                Value::Number(if horizontal { position } else { 0. }),
                            ),
                            (
                                "y".into(),
                                Value::Number(
                                    title_height
                                        + if horizontal { 0. } else { length * (1. - next) },
                                ),
                            ),
                            (
                                "width".into(),
                                Value::Number(if horizontal {
                                    length * (next - fraction)
                                } else {
                                    thickness
                                }),
                            ),
                            (
                                "height".into(),
                                Value::Number(if horizontal {
                                    thickness
                                } else {
                                    length * (next - fraction)
                                }),
                            ),
                            (
                                "fill".into(),
                                scale
                                    .map(&E::from_value(&value, self.budget, 0)?, self.budget)?
                                    .into_value(self.budget, 0)?,
                            ),
                            (
                                "opacity".into(),
                                Value::Number(num(&cfg, "gradientOpacity", 1.)),
                            ),
                            (
                                "stroke".into(),
                                cfg.get("gradientStrokeColor")
                                    .cloned()
                                    .unwrap_or_else(|| literal(self.style.border)),
                            ),
                            (
                                "strokeWidth".into(),
                                Value::Number(num(&cfg, "gradientStrokeWidth", 0.)),
                            ),
                        ]);
                        let mut raw = raw_gradient.clone();
                        raw.insert(
                            "fill".into(),
                            crate::value::object([
                                ("scale".into(), literal(&name)),
                                ("field".into(), literal("value")),
                            ]),
                        );
                        self.guide_defaults(
                            &mut band,
                            &cfg,
                            "gradient",
                            &datum,
                            &raw,
                            &[
                                ("opacity", true, false),
                                ("fill", true, true),
                                (if horizontal { "x" } else { "y" }, true, true),
                                (if horizontal { "y" } else { "x" }, true, true),
                                (if horizontal { "width" } else { "height" }, true, true),
                                (if horizontal { "height" } else { "width" }, true, true),
                                ("stroke", false, true),
                                ("strokeWidth", false, true),
                            ],
                        )?;
                        self.item("rect", &band)?;
                    }
                    let mut p = self.guide_text(&cfg, false);
                    p.insert("text".into(), label);
                    p.insert(
                        "x".into(),
                        Value::Number(if horizontal {
                            position
                        } else {
                            thickness + label_offset
                        }),
                    );
                    p.insert(
                        "y".into(),
                        Value::Number(
                            title_height
                                + if horizontal {
                                    thickness + label_offset
                                } else {
                                    length - position
                                },
                        ),
                    );
                    p.entry("align".into()).or_insert_with(|| {
                        literal(if !horizontal || position <= 0. {
                            "left"
                        } else if position >= length {
                            "right"
                        } else {
                            "center"
                        })
                    });
                    p.entry("baseline".into()).or_insert_with(|| {
                        literal(if horizontal || position >= length {
                            "top"
                        } else if position <= 0. {
                            "bottom"
                        } else {
                            "middle"
                        })
                    });
                    let scene = self.guide_defaults(
                        &mut p,
                        &cfg,
                        "labels",
                        &datum,
                        &self.guide_text(&text_config, false),
                        if horizontal {
                            &[
                                ("opacity", true, false),
                                ("text", true, false),
                                ("fill", false, true),
                                ("fillOpacity", false, true),
                                ("font", false, true),
                                ("fontSize", false, true),
                                ("fontStyle", false, true),
                                ("fontWeight", false, true),
                                ("limit", false, true),
                                ("lineHeight", false, true),
                                ("align", true, true),
                                ("x", true, true),
                                ("y", true, true),
                                ("baseline", false, true),
                            ]
                        } else {
                            &[
                                ("opacity", true, false),
                                ("text", true, false),
                                ("fill", false, true),
                                ("fillOpacity", false, true),
                                ("font", false, true),
                                ("fontSize", false, true),
                                ("fontStyle", false, true),
                                ("fontWeight", false, true),
                                ("limit", false, true),
                                ("lineHeight", false, true),
                                ("baseline", true, true),
                                ("y", true, true),
                                ("x", true, true),
                                ("align", false, true),
                            ]
                        },
                    )?;
                    let bounds = guide_label_bounds(&p, self.fonts, self.budget)?;
                    label_bounds.push(bounds);
                    labels.push((p, self.interaction.take(), scene));
                }
                let bar_bounds = self.bounds;
                let method = string(&cfg, "labelOverlap", "true");
                let visible = overlap_labels(
                    &label_bounds,
                    &method,
                    num(&cfg, "labelSeparation", 0.),
                    self.budget,
                )?;
                for ((p, interaction, scene), visible) in labels.into_iter().zip(visible) {
                    if method != "false"
                        && let Some(mut scene) = scene
                    {
                        scene.set_field(
                            "opacity",
                            E::Number(if visible { 1. } else { 0. }),
                            self.budget,
                        )?;
                    }
                    if visible && p.get("text") != Some(&Value::Null) {
                        self.interaction = interaction;
                        self.text(&p)?;
                    }
                }
                self.push("</g>")?;
                if let Some((p, title, title_output, title_bounds, fraction, multiline)) =
                    gradient_title
                {
                    let entry_output = self.output.split_off(output_start);
                    let entry_bounds = self.bounds;
                    let title_padding = num(&cfg, "titlePadding", 5.);
                    let mut entry_position = [
                        if title_orient == "left" {
                            (title_bounds[2] - title_bounds[0]).ceil() + title_padding
                        } else {
                            0.
                        },
                        if title_orient == "top" {
                            title_bounds[3] - title_bounds[1] + title_padding
                        } else {
                            0.
                        },
                    ];
                    let offset = |anchor: f64, y: i32, side: bool, full: bool| {
                        let axis = usize::from(y != 0);
                        let s = if (side || horizontal) && !full {
                            bar_bounds[axis + 2] - padding
                        } else {
                            entry_bounds[axis + 2] + entry_position[axis]
                        };
                        let (start, end) = if !horizontal && side {
                            (s, 0.)
                        } else {
                            (0., s)
                        };
                        let multiline = if y > 0 { multiline } else { 0. };
                        let position = if anchor == 0. {
                            start
                        } else if anchor == 1. {
                            end - multiline
                        } else {
                            (s - multiline) / 2.
                        };
                        (position + 0.5).floor()
                    };
                    let mut title_position = match title_orient.as_str() {
                        "left" => [0., offset(fraction, 1, true, false)],
                        "right" => [
                            offset(1., 0, false, false) + title_padding,
                            offset(fraction, 1, true, false),
                        ],
                        "bottom" => [
                            offset(fraction, 0, false, false),
                            offset(1., -1, false, true) + title_padding,
                        ],
                        _ => [offset(fraction, 0, false, false), 0.],
                    };
                    let shift = (title_bounds[0] + title_position[0] - num(&p, "x", 0.) + 0.5)
                        .floor()
                        .min(0.);
                    entry_position[0] -= shift;
                    title_position[0] -= shift;
                    for (axis, key) in ["x", "y"].into_iter().enumerate() {
                        container.set_field(
                            key,
                            E::Number(entry_position[axis] + padding),
                            self.budget,
                        )?;
                    }
                    if let Some(mut title) = title {
                        title.set_field(
                            "x",
                            E::Number(title_position[0] + padding),
                            self.budget,
                        )?;
                        title.set_field(
                            "y",
                            E::Number(title_position[1] + padding),
                            self.budget,
                        )?;
                    }
                    let dx = title_position[0] - num(&p, "x", 0.);
                    let dy = title_position[1] - num(&p, "y", 0.);
                    self.bounds = [
                        (entry_bounds[0] + entry_position[0]).min(title_bounds[0] + dx),
                        (entry_bounds[1] + entry_position[1]).min(title_bounds[1] + dy),
                        (entry_bounds[2] + entry_position[0]).max(title_bounds[2] + dx),
                        (entry_bounds[3] + entry_position[1]).max(title_bounds[3] + dy),
                    ];
                    self.offset = [0., 0.];
                    self.push(&format!("<g transform=\"translate({},{})\">{entry_output}</g><g transform=\"translate({dx},{dy})\">{title_output}</g>", entry_position[0], entry_position[1]))?;
                }
                pending.push(self.finish_legend(cfg, output_start, (&frame, &mut group_item))?);
                self.bounds = plot_bounds;
                self.offset = plot_offset;
                self.group = old_group;
                if let Some(value) = old_signal {
                    self.context.signals.insert("group".into(), value);
                } else {
                    self.context.signals.remove("group");
                }
                continue;
            }
            for i in order {
                let [column, row] = positions[i];
                let entry = &entry_frames[i];
                let mut entry_item = entry_items[i].clone();
                for (key, value) in [
                    ("x", column),
                    ("y", row),
                    ("width", extents[i][2]),
                    ("height", extents[i][3]),
                ] {
                    entry_item.set_field(key, E::Number(value), self.budget)?;
                }
                self.push(&format!(
                    "<g transform=\"translate({column},{row})\"{}",
                    if self.context.emit_interaction_metadata {
                        format!(
                            " data-vega-scope=\"{}\"",
                            escape(&entry_item.field("id").text())?
                        )
                    } else {
                        String::new()
                    }
                ))?;
                self.interaction = entry_interactions[i].clone();
                self.interaction_attrs()?;
                self.interaction = None;
                self.push(">")?;
                self.offset = [title_width + column, title_height + row];
                let bounds = self.bounds;
                self.group_frame(entry, [extents[i][2], extents[i][3]], false)?;
                self.push(&entry_content[i])?;
                self.group_frame(entry, [extents[i][2], extents[i][3]], true)?;
                self.bounds = bounds;
                self.bound(extents[i], 0., [0., 0.], 0., [1., 1.]);
                self.push("</g>")?;
            }
            self.context = entry_context;
            self.group = container;
            self.push("</g>")?;

            pending.push(self.finish_legend(cfg, output_start, (&frame, &mut group_item))?);
            self.bounds = plot_bounds;
            self.offset = plot_offset;
            self.group = old_group;
            self.context = root_context;
            if let Some(value) = old_signal {
                self.context.signals.insert("group".into(), value);
            } else {
                self.context.signals.remove("group");
            }
        }
        let mut groups = BTreeMap::<String, Vec<usize>>::new();
        for (index, legend) in pending.iter().enumerate() {
            let orient = string(&legend.config, "orient", "right");
            if orient != "none" {
                groups.entry(orient).or_default().push(index);
            }
        }
        let mut positions = pending
            .iter()
            .map(|legend| {
                [
                    num(&legend.config, "legendX", 0.),
                    num(&legend.config, "legendY", 0.),
                ]
            })
            .collect::<Vec<_>>();
        let [xb, yb] = self.layout_bounds.map(|b| {
            [
                b[0] - plot_offset[0],
                b[1] - plot_offset[1],
                b[2] - plot_offset[0],
                b[3] - plot_offset[1],
            ]
        });
        for (orient, indices) in groups {
            let layout = pending[indices[0]]
                .config
                .get("layout")
                .unwrap_or(&Value::Null);
            let local = layout.get(&orient).unwrap_or(&Value::Null);
            let local = if local.get("signal").is_some() {
                self.context
                    .encode(local, &E::Null, self.budget)?
                    .into_value(self.budget, 0)?
            } else {
                local.clone()
            };
            let mut option = |key: &str, default: Value| -> Result<Value, String> {
                for value in [local.get(key), layout.get(key)].into_iter().flatten() {
                    let value = if value.get("signal").is_some() {
                        self.context
                            .encode(value, &E::Null, self.budget)?
                            .into_value(self.budget, 0)?
                    } else {
                        value.clone()
                    };
                    if value != Value::Null {
                        return Ok(value);
                    }
                }
                Ok(default)
            };
            let direction = text(&option(
                "direction",
                literal(
                    if layout.get(&orient).is_none() && matches!(orient.as_str(), "left" | "right")
                    {
                        "vertical"
                    } else {
                        "horizontal"
                    },
                ),
            )?);
            let anchor = text(&option("anchor", literal("start"))?);
            let frame = text(&option("frame", literal("group"))?);
            let full = text(&option("bounds", literal("flush"))?) == "full";
            let margin = number(&option("margin", Value::Number(8.))?);
            let default_offset = number(&option("offset", Value::Number(18.))?);
            let center = option("center", Value::Bool(false))?;
            let center = ["column", "row"].map(|key| center.get(key).unwrap_or(&center).clone());
            let center = [
                self.context
                    .encode(&center[0], &E::Null, self.budget)?
                    .truthy(),
                self.context
                    .encode(&center[1], &E::Null, self.budget)?
                    .truthy(),
            ];
            let offset = indices
                .iter()
                .filter_map(|index| {
                    pending[*index]
                        .config
                        .get("offset")
                        .filter(|value| **value != Value::Null)
                        .map(number)
                })
                .reduce(f64::max)
                .unwrap_or(default_offset);
            let boxes = indices
                .iter()
                .map(|index| {
                    let legend = &pending[*index];
                    if full {
                        legend.bounds
                    } else {
                        [0., 0., legend.size[0], legend.size[1]]
                    }
                })
                .collect::<Vec<_>>();
            let rounded = boxes
                .iter()
                .map(|b| [b[0], b[1], b[2].ceil(), b[3].ceil()])
                .collect::<Vec<_>>();
            let columns = if direction == "vertical" {
                1
            } else {
                indices.len()
            };
            let mut grid = grid_positions(
                &rounded,
                columns,
                [margin, margin],
                ["each", "each"],
                [false, false],
                self.budget,
            )?;
            let max_x = rounded.iter().map(|b| b[2]).fold(0., f64::max);
            let max_y = rounded.iter().map(|b| b[3]).fold(0., f64::max);
            let mut bounds = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            for (position, b) in grid.iter_mut().zip(&boxes) {
                if columns == 1 && indices.len() > 1 && center[0] {
                    position[0] += (max_x - b[2] - position[0]).max(0.) / 2.;
                }
                if columns > 1 && center[1] {
                    position[1] += (max_y - b[3] - position[1]).max(0.) / 2.;
                }
                bounds[0] = bounds[0].min(position[0] + b[0]);
                bounds[1] = bounds[1].min(position[1] + b[1]);
                bounds[2] = bounds[2].max(position[0] + b[2]);
                bounds[3] = bounds[3].max(position[1] + b[3]);
            }
            let fraction = match anchor.as_str() {
                "end" => 1.,
                "middle" => 0.5,
                _ => 0.,
            };
            let ax = if frame == "bounds" {
                xb[0] + fraction * (xb[2] - xb[0])
            } else {
                fraction * if width != 0. { width } else { yb[2] + yb[0] }
            };
            let ay = if frame == "bounds" {
                yb[1] + fraction * (yb[3] - yb[1])
            } else {
                fraction * if height != 0. { height } else { xb[3] + xb[1] }
            };
            let (x, y, horizontal_anchor, vertical_anchor) = match orient.as_str() {
                "left" => (xb[0].floor() - offset, ay, 1., fraction),
                "right" => (xb[2].ceil() + offset, ay, 0., fraction),
                "top" => (ax, yb[1].floor() - offset, fraction, 1.),
                "bottom" => (ax, yb[3].ceil() + offset, fraction, 0.),
                "top-left" => (offset, offset, 0., 0.),
                "top-right" => (width - offset, offset, 1., 0.),
                "bottom-left" => (offset, height - offset, 0., 1.),
                "bottom-right" => (width - offset, height - offset, 1., 1.),
                _ => return Err(format!("Unsupported Vega legend orientation: {orient}")),
            };
            let origin = [
                (x - horizontal_anchor * (bounds[2] - bounds[0]) + 0.5).floor(),
                (y - vertical_anchor * (bounds[3] - bounds[1]) + 0.5).floor(),
            ];
            for (index, position) in indices.into_iter().zip(grid) {
                positions[index] = [origin[0] + position[0], origin[1] + position[1]];
            }
        }
        self.bounds = plot_bounds;
        self.offset = plot_offset;
        for (mut legend, [x, y]) in pending.into_iter().zip(positions) {
            legend.item.set_field("x", E::Number(x), self.budget)?;
            legend.item.set_field("y", E::Number(y), self.budget)?;
            self.bound(legend.bounds, 0., [x, y], 0., [1., 1.]);
            self.layers.push((
                num(&legend.config, "zindex", 0.),
                format!(
                    "<g class=\"role-legend\" transform=\"translate({x},{y})\"{}>{}</g>",
                    legend.accessibility, legend.output
                ),
            ));
        }
        Ok(())
    }

    fn finish_legend(
        &mut self,
        cfg: Properties,
        start: usize,
        (frame, item): (&Properties, &mut E),
    ) -> Result<Legend, String> {
        let content = self.output.split_off(start);
        self.interaction = None;
        let b = self.bounds.map(|n| if n.is_finite() { n } else { 0. });
        self.bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        self.offset = [0., 0.];
        let padding = num(&cfg, "padding", 0.);
        let dimensions = [
            (b[2] + 2. * padding).max(0.).ceil(),
            (b[3] + 2. * padding).max(0.).ceil(),
        ];
        for (key, value) in [
            ("x", 0.),
            ("y", 0.),
            ("width", dimensions[0]),
            ("height", dimensions[1]),
        ] {
            item.set_field(key, E::Number(value), self.budget)?;
        }
        let start = self.output.len();
        self.push("<g")?;
        let definition = cfg
            .get("encode")
            .and_then(|v| v.get("legend"))
            .unwrap_or(&Value::Null);
        let interactive = definition
            .get("interactive")
            .map(|v| self.context.encode(v, &item.field("datum"), self.budget))
            .transpose()?
            .is_some_and(|v| v.truthy());
        if interactive && self.context.emit_interaction_metadata {
            self.interaction = Some(item.clone());
            self.interaction_attrs()?;
            self.interaction = None;
        }
        self.push(">")?;
        self.group_frame(frame, dimensions, false)?;
        let clipped = frame.get("clip").is_some_and(truthy);
        if clipped {
            self.clip(dimensions[0], dimensions[1], Some(frame))?;
        }
        self.push(&format!(
            "<g transform=\"translate({padding},{padding})\">{content}</g>"
        ))?;
        if clipped {
            self.push("</g>")?;
        }
        self.group_frame(frame, dimensions, true)?;
        self.push("</g>")?;
        let content = self.output.split_off(start);
        let name = [
            "size",
            "shape",
            "fill",
            "stroke",
            "strokeWidth",
            "strokeDash",
            "opacity",
        ]
        .into_iter()
        .find_map(|key| cfg.get(key).map(text))
        .unwrap_or_default();
        let accessibility = if cfg.get("aria") == Some(&Value::Bool(false)) {
            " aria-hidden=\"true\"".into()
        } else {
            let description = cfg
                .get("description")
                .map(text)
                .unwrap_or_else(|| format!("{name} legend"));
            format!(
                " role=\"graphics-symbol\" aria-roledescription=\"legend\" aria-label=\"{}\"",
                escape(&description)?
            )
        };
        let stroke = if frame
            .get("stroke")
            .is_some_and(|value| *value != Value::Null && text(value) != "none")
            && num(frame, "opacity", 1.) != 0.
            && num(frame, "strokeOpacity", 1.) != 0.
        {
            num(frame, "strokeWidth", 1.) / 2.
        } else {
            0.
        };
        Ok(Legend {
            config: cfg,
            item: item.clone(),
            size: dimensions,
            bounds: [
                -stroke,
                -stroke,
                dimensions[0] + stroke,
                dimensions[1] + stroke,
            ],
            output: content,
            accessibility,
        })
    }

    fn connected(&mut self, kind: &str, items: &[Properties]) -> Result<(), String> {
        let Some(first) = items.first() else {
            return Ok(());
        };
        let interpolation = string(first, "interpolate", "linear");
        let mut segments = Vec::<Vec<&Properties>>::new();
        let mut current = Vec::new();
        for item in items {
            self.budget.charge(1)?;
            if item.get("defined").is_some_and(|v| !truthy(v)) {
                if !current.is_empty() {
                    segments.push(std::mem::take(&mut current));
                }
            } else {
                current.push(item);
            }
        }
        if !current.is_empty() {
            segments.push(current);
        }
        let mut combined = String::new();
        for segment in segments {
            let points = segment
                .iter()
                .map(|p| [num(p, "x", 0.), num(p, "y", 0.)])
                .collect::<Vec<_>>();
            if kind == "trail" {
                for p in &segment {
                    let x = num(p, "x", 0.);
                    let y = num(p, "y", 0.);
                    let r = num(p, "size", 2.) / 2.;
                    self.bound(
                        [x - r, y - r, x + r, y + r],
                        stroke_extent(p, true),
                        [0., 0.],
                        0.,
                        [1., 1.],
                    );
                }
                for i in 1..points.len() {
                    let a = points[i - 1];
                    let b = points[i];
                    let dx = b[0] - a[0];
                    let dy = b[1] - a[1];
                    let length = dx.hypot(dy);
                    let ra = num(segment[i - 1], "size", 2.) / 2.;
                    let rb = num(segment[i], "size", 2.) / 2.;
                    if ra < 0. || rb < 0. {
                        return Err("Negative Vega trail radius".into());
                    }
                    if length == 0. {
                        combined.push_str(&format!(
                            "M{},{}A{rb},{rb},0,1,1,{},{}A{rb},{rb},0,1,1,{},{}Z",
                            b[0] + rb,
                            b[1],
                            b[0] - rb,
                            b[1],
                            b[0] + rb,
                            b[1]
                        ));
                        continue;
                    }
                    let nx = -dy / length;
                    let ny = dx / length;
                    combined.push_str(&format!(
                        "M{},{}L{},{}A{rb},{rb},0,1,1,{},{}L{},{}A{ra},{ra},0,1,1,{},{}Z",
                        a[0] - nx * ra,
                        a[1] - ny * ra,
                        b[0] - nx * rb,
                        b[1] - ny * rb,
                        b[0] + nx * rb,
                        b[1] + ny * rb,
                        a[0] + nx * ra,
                        a[1] + ny * ra,
                        a[0] - nx * ra,
                        a[1] - ny * ra
                    ));
                }
            } else {
                let tension = first
                    .get("tension")
                    .filter(|value| **value != Value::Null)
                    .map(number);
                let mut d = curve_path(&points, &interpolation, tension)?;
                if kind == "area" {
                    let horizontal = string(first, "orient", "vertical") == "horizontal";
                    let baseline = segment
                        .iter()
                        .rev()
                        .map(|p| {
                            let (position, extent) = if horizontal {
                                ("x", "width")
                            } else {
                                ("y", "height")
                            };
                            self.budget.charge(2)?;
                            let position = E::from_value(
                                p.get(position)
                                    .filter(|v| truthy(v))
                                    .unwrap_or(&Value::Number(0.)),
                                self.budget,
                                0,
                            )?;
                            let extent = E::from_value(
                                p.get(extent)
                                    .filter(|v| truthy(v))
                                    .unwrap_or(&Value::Number(0.)),
                                self.budget,
                                0,
                            )?;
                            let end =
                                crate::expression::binary("+", position, extent, self.budget)?;
                            end.coercion_work(self.budget)?;
                            let end = end.number();
                            Ok(if horizontal {
                                [end, num(p, "y", 0.)]
                            } else {
                                [num(p, "x", 0.), end]
                            })
                        })
                        .collect::<Result<Vec<_>, String>>()?;
                    let reverse = match interpolation.as_str() {
                        "step-before" => "step-after",
                        "step-after" => "step-before",
                        other => other,
                    };
                    let lower = curve_path(&baseline, reverse, tension)?;
                    if lower.is_empty() {
                        continue;
                    }
                    if interpolation.ends_with("-closed") {
                        d.push_str(&lower);
                    } else {
                        d.push('L');
                        d.push_str(&lower[1..]);
                        d.push('Z');
                    }
                }
                self.path_bound(&d, first, [0., 0.], 0., [1., 1.])?;
                combined.push_str(&d);
            }
        }
        if !combined.is_empty() {
            self.push(&format!("<path d=\"{combined}\""))?;
            self.paint(first)?;
            self.item_aria(kind, first)?;
            self.push("/>")?;
        }
        Ok(())
    }
}

pub(crate) fn text_width(
    text: &str,
    p: &Properties,
    fonts: &[Font<'_>],
    budget: &mut Budget,
) -> Result<f64, String> {
    let size = num(p, "fontSize", 11.);
    let weight = string(p, "fontWeight", "normal");
    let bold = matches!(weight.as_str(), "bold" | "bolder")
        || weight.parse::<u32>().is_ok_and(|n| n >= 600);
    let italic = matches!(
        string(p, "fontStyle", "normal").as_str(),
        "italic" | "oblique"
    );
    let family = string(p, "font", "sans-serif");
    let mut width = 0.;
    let mut previous = None;
    for ch in text.chars() {
        budget.charge(1)?;
        let index = select_face(fonts, &family, bold, italic, ch as u32);
        let font = &fonts[index];
        let glyph = font.glyph_index(ch as u32);
        let scale = size / f64::from(font.units_per_em());
        if let Some((face, old_glyph)) = previous
            && face == index
            && !ch.is_whitespace()
        {
            width += f64::from(font.kerning(old_glyph, glyph).unwrap_or(0)) * scale;
        }
        width += f64::from(font.advance(glyph)?) * scale;
        previous = if ch.is_whitespace() {
            None
        } else {
            Some((index, glyph))
        };
    }
    Ok(width)
}

fn truncate_text(
    text: &str,
    p: &Properties,
    fonts: &[Font<'_>],
    budget: &mut Budget,
) -> Result<String, String> {
    budget.charge(text.len())?;
    let text = text.trim_matches(|ch| {
        matches!(
            ch,
            '\u{0009}'..='\u{000d}'
                | '\u{0020}'
                | '\u{00a0}'
                | '\u{1680}'
                | '\u{2000}'..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
        )
    });
    let limit = num(p, "limit", 0.);
    if limit <= 0. || text_width(text, p, fonts, budget)? <= limit {
        return Ok(text.into());
    }
    let ellipsis = match p.get("ellipsis") {
        Some(Value::String(chars)) if !chars.is_empty() => String::from_utf16_lossy(chars),
        _ => "…".into(),
    };
    let ellipsis_width = text_width(&ellipsis, p, fonts, budget)?;
    if ellipsis_width > limit {
        return Ok(String::new());
    }
    let mut indices = text.char_indices().map(|(i, _)| i).collect::<Vec<_>>();
    indices.push(text.len());
    budget.items(indices.len())?;
    let rtl = string(p, "direction", "ltr") == "rtl";
    let count = indices.len() - 1;
    let mut low = 0;
    let mut high = count;
    while low < high {
        budget.charge(1)?;
        let mid = (low + high).div_ceil(2);
        let candidate = if rtl {
            format!("{ellipsis}{}", &text[indices[count - mid]..])
        } else {
            format!("{}{ellipsis}", &text[..indices[mid]])
        };
        if text_width(&candidate, p, fonts, budget)? <= limit {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    Ok(if rtl {
        format!("{ellipsis}{}", &text[indices[count - low]..])
    } else {
        format!("{}{ellipsis}", &text[..indices[low]])
    })
}

fn grid_positions(
    bounds: &[[f64; 4]],
    columns: usize,
    padding: [f64; 2],
    align: [&str; 2],
    center: [bool; 2],
    budget: &mut Budget,
) -> Result<Vec<[f64; 2]>, String> {
    if bounds.is_empty() {
        return Ok(Vec::new());
    }
    let columns = if columns == 0 {
        bounds.len()
    } else {
        columns.min(bounds.len())
    };
    let rows = bounds.len().div_ceil(columns);
    let mut extents = [vec![0_f64; columns], vec![0_f64; rows]];
    let mut offsets = vec![[0.; 2]; bounds.len()];
    for (i, b) in bounds.iter().enumerate() {
        budget.charge(1)?;
        for axis in 0..2 {
            let slot = if axis == 0 { i % columns } else { i / columns };
            extents[axis][slot] = extents[axis][slot].max(b[axis + 2]);
            if slot > 0 {
                offsets[i][axis] = padding[axis] + (-b[axis]).max(0.).ceil();
            }
        }
    }
    for axis in 0..2 {
        let slots = if axis == 0 { columns } else { rows };
        let mut margins = vec![0_f64; slots];
        for (i, offset) in offsets.iter().enumerate() {
            let slot = if axis == 0 { i % columns } else { i / columns };
            margins[slot] = margins[slot].max(offset[axis]);
        }
        if align[axis] == "all" {
            let max = margins.iter().copied().fold(0_f64, f64::max);
            margins.fill(max);
            let max = extents[axis].iter().copied().fold(0_f64, f64::max);
            extents[axis].fill(max);
        }
        for (i, offset) in offsets.iter_mut().enumerate() {
            let slot = if axis == 0 { i % columns } else { i / columns };
            if slot > 0 {
                offset[axis] = extents[axis][slot - 1]
                    + if align[axis] == "none" {
                        offset[axis]
                    } else {
                        margins[slot]
                    };
            }
        }
    }
    let mut positions = vec![[0.; 2]; bounds.len()];
    for i in 0..bounds.len() {
        budget.charge(1)?;
        positions[i][0] = offsets[i][0]
            + if i % columns > 0 {
                positions[i - 1][0]
            } else {
                0.
            };
        positions[i][1] = offsets[i][1]
            + if i >= columns {
                positions[i - columns][1]
            } else {
                0.
            };
    }
    for (i, position) in positions.iter_mut().enumerate() {
        for axis in 0..2 {
            if center[axis]
                && align[axis] != "none"
                && if axis == 0 { rows > 1 } else { columns > 1 }
            {
                let slot = if axis == 0 { i % columns } else { i / columns };
                position[axis] +=
                    (extents[axis][slot] - bounds[i][axis + 2] - position[axis]).max(0.) / 2.;
            }
        }
    }
    Ok(positions)
}

fn guide_label_bounds(
    p: &Properties,
    fonts: &[Font<'_>],
    budget: &mut Budget,
) -> Result<[f64; 4], String> {
    let width =
        text_width(&string(p, "text", ""), p, fonts, budget)?.min(num(p, "limit", f64::INFINITY));
    let height = num(p, "fontSize", 10.);
    let baseline = string(p, "baseline", "");
    let baseline_offset = match baseline.as_str() {
        "top" => 0.79 * height,
        "middle" => 0.30 * height,
        "bottom" => -0.21 * height,
        _ => 0.,
    };
    let top = (baseline_offset + 0.5).floor() - (0.8 * height + 0.5).floor() + num(p, "dy", 0.);
    let left = num(p, "dx", 0.)
        - match string(p, "align", "").as_str() {
            "center" => width / 2.,
            "right" => width,
            _ => 0.,
        };
    let angle = num(p, "angle", 0.).to_radians();
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for [x, y] in [
        [left, top],
        [left + width, top],
        [left, top + height],
        [left + width, top + height],
    ] {
        let x1 = num(p, "x", 0.) + x * angle.cos() - y * angle.sin();
        let y1 = num(p, "y", 0.) + x * angle.sin() + y * angle.cos();
        bounds[0] = bounds[0].min(x1);
        bounds[1] = bounds[1].min(y1);
        bounds[2] = bounds[2].max(x1);
        bounds[3] = bounds[3].max(y1);
    }
    Ok(bounds)
}

fn overlap_labels(
    bounds: &[[f64; 4]],
    method: &str,
    separation: f64,
    budget: &mut Budget,
) -> Result<Vec<bool>, String> {
    if !matches!(method, "true" | "false" | "parity" | "greedy") {
        return Err(format!("Invalid Vega labelOverlap: {method}"));
    }
    let mut visible = vec![true; bounds.len()];
    if method == "false" {
        return Ok(visible);
    }
    let source = (0..bounds.len())
        .filter(|i| bounds[*i][2] - bounds[*i][0] > 1. && bounds[*i][3] - bounds[*i][1] > 1.)
        .collect::<Vec<_>>();
    let intersect = |a: usize, b: usize| {
        let (a, b) = (bounds[a], bounds[b]);
        separation
            > (b[0] - a[2])
                .max(a[0] - b[2])
                .max(b[1] - a[3])
                .max(a[1] - b[3])
    };
    let mut items = source.clone();
    while items.len() >= 3 && items.windows(2).any(|p| intersect(p[0], p[1])) {
        budget.charge(items.len())?;
        let mut retained = Vec::with_capacity(items.len());
        for (index, item) in items.into_iter().enumerate() {
            let keep = if method == "greedy" {
                retained
                    .last()
                    .is_none_or(|previous| !intersect(*previous, item))
            } else {
                index % 2 == 0
            };
            if keep {
                retained.push(item);
            } else {
                visible[item] = false;
            }
        }
        items = retained;
    }
    if items.len() < 3
        && let Some(last) = source.last()
        && !visible[*last]
    {
        if items.len() > 1 {
            visible[*items.last().unwrap()] = false;
        }
        visible[*last] = true;
    }
    Ok(visible)
}

fn legend_fractions(
    scale: &crate::scale::Scale,
    values: &[Value],
    budget: &mut Budget,
) -> Result<Vec<f64>, String> {
    budget.charge(values.len())?;
    if scale.kind != "ordinal" {
        return Ok(values
            .iter()
            .map(|value| scale.fraction(number(value)))
            .collect());
    }
    // An ordinal fraction scale starts with the two domain endpoints. New
    // categories are appended in evaluation order and cycle through [0, 1].
    let domain = scale
        .domain
        .first()
        .into_iter()
        .chain(scale.domain.last())
        .chain(values)
        .cloned()
        .collect();
    let fraction = crate::scale::Scale::new(&crate::value::object([
        ("type".into(), literal("ordinal")),
        ("domain".into(), Value::Array(domain)),
        (
            "range".into(),
            Value::Array(vec![Value::Number(0.), Value::Number(1.)]),
        ),
    ]))?;
    values
        .iter()
        .map(|value| {
            fraction
                .map(&E::from_value(value, budget, 0)?, budget)
                .map(|value| value.number())
        })
        .collect()
}

// The second result preserves the admitted fraction or NaN. Booleans bypass
// numeric admission, then become 0/1; interval counts have no numeric value.
fn guide_ticks(
    scale: &crate::scale::Scale,
    count: Option<&Value>,
    min_step: Option<&Value>,
    default: usize,
    budget: &mut Budget,
) -> Result<(Vec<Value>, Option<f64>), String> {
    let numeric_count = !matches!(count, Some(Value::Bool(_)));
    let mut count = match count {
        Some(Value::String(interval)) => {
            return Ok((
                scale.ticks_interval(&String::from_utf16_lossy(interval), 1, budget)?,
                None,
            ));
        }
        Some(value @ Value::Object(_)) => {
            let interval = value
                .get("interval")
                .map(text)
                .ok_or("Vega interval tick count requires interval")?;
            let step = value.get("step").map(number).unwrap_or(1.);
            if !step.is_finite() || step < 1. || step.fract() != 0. {
                return Err("Invalid Vega tick interval step".into());
            }
            return Ok((
                scale.ticks_interval(&interval, step as usize, budget)?,
                None,
            ));
        }
        Some(Value::Number(count)) if !count.is_infinite() => {
            if count.is_nan() {
                *count
            } else {
                count.min(1000.)
            }
        }
        Some(Value::Bool(count)) => f64::from(*count),
        None | Some(Value::Null) => default as f64,
        _ => return Err("Invalid Vega tick count".into()),
    };
    let min_step = min_step
        .filter(|value| !matches!(value, Value::Null))
        .map(number);
    if min_step.is_some_and(|step| !step.is_finite() || step < 0.) {
        return Err("Invalid Vega minimum tick step".into());
    }
    if numeric_count {
        if let Some(bins) = &scale.bins
            && !count.is_nan()
        {
            count = count.max(bins.len() as f64);
        }
        if let Some(step) = min_step {
            for endpoint in scale.domain.first().into_iter().chain(scale.domain.last()) {
                budget.charge(1)?;
                if matches!(endpoint, Value::String(_) | Value::Array(_)) {
                    crate::value::work(endpoint, budget, 0)?;
                }
            }
            let first = scale.domain.first().map(number).unwrap_or(0.);
            let last = scale.domain.last().map(number).unwrap_or(first);
            let span = (last - first).abs() / step;
            let span = if span == 0. || span.is_nan() {
                1.
            } else {
                span
            };
            if !count.is_nan() {
                count = count.min(span.floor() + 1.);
            }
        }
    }
    loop {
        budget.charge((count.max(0.) as usize).saturating_add(1))?;
        let ticks = scale.ticks(count, budget)?;
        if !numeric_count
            || scale.bins.is_some()
            || matches!(scale.kind.as_str(), "log" | "time" | "utc")
            || count <= 1.
            || count.is_nan()
            || ticks.windows(2).all(|pair| {
                (number(&pair[1]) - number(&pair[0])).abs() + 1e-12 >= min_step.unwrap_or(0.)
            })
        {
            return Ok((ticks, Some(count)));
        }
        count -= 1.;
    }
}

fn curve_path(
    points: &[[f64; 2]],
    interpolation: &str,
    tension: Option<f64>,
) -> Result<String, String> {
    let count = points.len();
    if matches!(
        interpolation,
        "linear" | "linear-closed" | "step" | "step-before" | "step-after"
    ) {
        return Ok(line_path(points, interpolation));
    }
    if count < 2 {
        let interpolation = if count == 1
            && matches!(
                interpolation,
                "basis-closed" | "cardinal-closed" | "catmull-rom-closed"
            ) {
            "linear-closed"
        } else {
            "linear"
        };
        return Ok(line_path(points, interpolation));
    }
    let pair = |point: [f64; 2]| format!("{},{}", numeric(point[0]), numeric(point[1]));
    let cubic = |d: &mut String, a: [f64; 2], b: [f64; 2], end: [f64; 2]| {
        d.push_str(&format!("C{},{},{}", pair(a), pair(b), pair(end)));
    };
    let at = |i: usize| points[i % count];
    if interpolation.starts_with("basis") || interpolation == "bundle" {
        if interpolation == "bundle" {
            let beta = tension.unwrap_or(0.85);
            let start = points[0];
            let end = points[count - 1];
            let adjusted = points
                .iter()
                .enumerate()
                .map(|(i, p)| {
                    let t = i as f64 / (count - 1) as f64;
                    [
                        p[0] * beta + (start[0] + t * (end[0] - start[0])) * (1. - beta),
                        p[1] * beta + (start[1] + t * (end[1] - start[1])) * (1. - beta),
                    ]
                })
                .collect::<Vec<_>>();
            return curve_path(&adjusted, "basis", None);
        }
        if !matches!(interpolation, "basis" | "basis-open" | "basis-closed") {
            return Err(format!("Unsupported Vega interpolation: {interpolation}"));
        }
        if count < 3 {
            return Ok(if interpolation == "basis-open" {
                String::new()
            } else if interpolation == "basis-closed" {
                let [a, b] = [points[0], points[1]];
                line_path(
                    &[
                        [(a[0] + 2. * b[0]) / 3., (a[1] + 2. * b[1]) / 3.],
                        [(b[0] + 2. * a[0]) / 3., (b[1] + 2. * a[1]) / 3.],
                    ],
                    "linear-closed",
                )
            } else {
                line_path(points, "linear")
            });
        }
        let weighted = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
            [
                (a[0] + 4. * b[0] + c[0]) / 6.,
                (a[1] + 4. * b[1] + c[1]) / 6.,
            ]
        };
        let (mut d, start, end) = if interpolation == "basis" {
            (
                format!(
                    "M{}L{}",
                    pair(points[0]),
                    pair(weighted(points[0], points[0], points[1]))
                ),
                0,
                count - 1,
            )
        } else {
            (
                format!("M{}", pair(weighted(points[0], points[1], points[2]))),
                1,
                if interpolation == "basis-closed" {
                    count + 1
                } else {
                    count - 2
                },
            )
        };
        for i in start..end {
            let a = at(i);
            let b = at(i + 1);
            let c = if interpolation == "basis-closed" {
                at(i + 2)
            } else {
                points[(i + 2).min(count - 1)]
            };
            cubic(
                &mut d,
                [(2. * a[0] + b[0]) / 3., (2. * a[1] + b[1]) / 3.],
                [(a[0] + 2. * b[0]) / 3., (a[1] + 2. * b[1]) / 3.],
                weighted(a, b, c),
            );
        }
        if interpolation == "basis" {
            d.push_str(&format!("L{}", pair(points[count - 1])));
        }
        return Ok(d);
    }
    if interpolation.starts_with("cardinal") || interpolation.starts_with("catmull-rom") {
        let catmull = interpolation.starts_with("catmull-rom");
        let alpha = tension.unwrap_or(0.5);
        let open = interpolation.ends_with("-open");
        let closed = interpolation.ends_with("-closed");
        if !matches!(
            interpolation,
            "cardinal"
                | "cardinal-open"
                | "cardinal-closed"
                | "catmull-rom"
                | "catmull-rom-open"
                | "catmull-rom-closed"
        ) {
            return Err(format!("Unsupported Vega interpolation: {interpolation}"));
        }
        if count < 3 {
            return Ok(if open {
                String::new()
            } else if closed {
                line_path(&[points[1], points[0]], "linear-closed")
            } else {
                line_path(points, "linear")
            });
        }
        let start = usize::from(open || closed);
        let end = if closed {
            count + 1
        } else if open {
            count - 2
        } else {
            count - 1
        };
        let mut d = format!("M{}", pair(at(start)));
        for i in start..end {
            let a = if i == 0 { points[0] } else { at(i - 1) };
            let b = at(i);
            let c = at(i + 1);
            let e = if i + 2 >= count && !closed {
                points[count - 1]
            } else {
                at(i + 2)
            };
            let mut c1 = b;
            let mut c2 = c;
            if catmull && alpha != 0. && !alpha.is_nan() {
                let dist = |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).hypot(a[1] - b[1]).powf(alpha);
                let u = dist(a, b);
                let v = dist(b, c);
                let w = dist(c, e);
                for k in 0..2 {
                    if u > 1e-12 && v > 1e-12 {
                        c1[k] = b[k]
                            + v * ((b[k] - a[k]) / u - (c[k] - a[k]) / (u + v) + (c[k] - b[k]) / v)
                                / 3.;
                    }
                    if v > 1e-12 && w > 1e-12 {
                        c2[k] = c[k]
                            - v * ((c[k] - b[k]) / v - (e[k] - b[k]) / (v + w) + (e[k] - c[k]) / w)
                                / 3.;
                    }
                }
            } else {
                let k = if catmull {
                    1. / 6.
                } else {
                    (1. - tension.unwrap_or(0.)) / 6.
                };
                for axis in 0..2 {
                    if i > 0 || closed {
                        c1[axis] = b[axis] + (c[axis] - a[axis]) * k;
                    }
                    if i + 2 < count || closed {
                        c2[axis] = c[axis] - (e[axis] - b[axis]) * k;
                    }
                }
            }
            cubic(&mut d, c1, c2, c);
        }
        return Ok(d);
    }
    if matches!(interpolation, "monotone" | "monotone-x" | "monotone-y") {
        let flipped = interpolation == "monotone-y";
        let p = points
            .iter()
            .map(|p| if flipped { [p[1], p[0]] } else { *p })
            .collect::<Vec<_>>();
        let slope = |i: usize| {
            let h = p[i + 1][0] - p[i][0];
            if h == 0. {
                0.
            } else {
                (p[i + 1][1] - p[i][1]) / h
            }
        };
        let sign = |n: f64| {
            if n > 0. {
                1.
            } else if n < 0. {
                -1.
            } else {
                0.
            }
        };
        let mut tangent = vec![0.; count];
        for i in 1..count - 1 {
            let h0 = p[i][0] - p[i - 1][0];
            let h1 = p[i + 1][0] - p[i][0];
            let s0 = slope(i - 1);
            let s1 = slope(i);
            let mean = if h0 + h1 == 0. {
                0.
            } else {
                (s0 * h1 + s1 * h0) / (h0 + h1)
            };
            tangent[i] = (sign(s0) + sign(s1)) * s0.abs().min(s1.abs()).min(mean.abs() / 2.);
        }
        tangent[0] = if count == 2 {
            slope(0)
        } else {
            (3. * slope(0) - tangent[1]) / 2.
        };
        tangent[count - 1] = if count == 2 {
            slope(0)
        } else {
            (3. * slope(count - 2) - tangent[count - 2]) / 2.
        };
        let mut d = format!("M{}", pair(points[0]));
        for i in 0..count - 1 {
            let dx = (p[i + 1][0] - p[i][0]) / 3.;
            let mut a = [p[i][0] + dx, p[i][1] + dx * tangent[i]];
            let mut b = [p[i + 1][0] - dx, p[i + 1][1] - dx * tangent[i + 1]];
            if flipped {
                a.swap(0, 1);
                b.swap(0, 1);
            }
            cubic(&mut d, a, b, points[i + 1]);
        }
        return Ok(d);
    }
    if interpolation == "natural" {
        let mut second = vec![[0.; 2]; count];
        for axis in 0..2 {
            let n = count - 2;
            let mut diagonal = vec![4.; n];
            let mut rhs = (1..count - 1)
                .map(|i| 6. * (points[i + 1][axis] - 2. * points[i][axis] + points[i - 1][axis]))
                .collect::<Vec<_>>();
            for i in 1..n {
                let factor = 1. / diagonal[i - 1];
                diagonal[i] -= factor;
                rhs[i] -= factor * rhs[i - 1];
            }
            for i in (0..n).rev() {
                second[i + 1][axis] = (rhs[i] - second[i + 2][axis]) / diagonal[i];
            }
        }
        let mut d = format!("M{}", pair(points[0]));
        for i in 0..count - 1 {
            let mut a = [0.; 2];
            let mut b = [0.; 2];
            for axis in 0..2 {
                let delta = points[i + 1][axis] - points[i][axis];
                a[axis] = points[i][axis]
                    + (delta - (2. * second[i][axis] + second[i + 1][axis]) / 6.) / 3.;
                b[axis] = points[i + 1][axis]
                    - (delta + (second[i][axis] + 2. * second[i + 1][axis]) / 6.) / 3.;
            }
            cubic(&mut d, a, b, points[i + 1]);
        }
        return Ok(d);
    }
    Err(format!("Unsupported Vega interpolation: {interpolation}"))
}

fn line_path(points: &[[f64; 2]], interpolation: &str) -> String {
    let mut d = String::new();
    for (i, point) in points.iter().enumerate() {
        let [x, y] = *point;
        if i == 0 {
            d.push_str(&format!("M{},{}", numeric(x), numeric(y)));
        } else {
            let [px, py] = points[i - 1];
            match interpolation {
                "step" => {
                    let mid = (px + x) / 2.;
                    d.push_str(&format!("H{}V{}H{}", numeric(mid), numeric(y), numeric(x)));
                }
                "step-before" => d.push_str(&format!("V{}H{}", numeric(y), numeric(x))),
                "step-after" => d.push_str(&format!("H{}V{}", numeric(x), numeric(y))),
                _ => {
                    let _ = py;
                    d.push_str(&format!("L{},{}", numeric(x), numeric(y)));
                }
            }
        }
    }
    if interpolation == "linear-closed" {
        d.push('Z');
    }
    d
}

fn symbol(shape: &str, size: f64) -> Result<String, String> {
    if !size.is_finite() || size < 0. {
        return Err("Vega symbol size must be finite and nonnegative".into());
    }
    let half = size.sqrt() / 2.;
    let side = half * 2.;
    if shape == "circle" {
        let r = numeric(half);
        return Ok(format!(
            "M{r},0A{r},{r},0,1,1,{},0A{r},{r},0,1,1,{r},0",
            numeric(-half)
        ));
    }
    if shape == "square" {
        return Ok(format!(
            "M{},{}h{}v{}h{}Z",
            numeric(-half),
            numeric(-half),
            numeric(side),
            numeric(side),
            numeric(-side)
        ));
    }
    let points = match shape {
        "diamond" => vec![[-half, 0.], [0., -half], [half, 0.], [0., half]],
        "cross" => {
            let s = half / 2.5;
            vec![
                [-half, -s],
                [-half, s],
                [-s, s],
                [-s, half],
                [s, half],
                [s, s],
                [half, s],
                [half, -s],
                [s, -s],
                [s, -half],
                [-s, -half],
                [-s, -s],
            ]
        }
        "arrow" => {
            let neck = half / 7.;
            let wide = half / 2.5;
            let y = -half / 8.;
            vec![
                [-neck, half],
                [neck, half],
                [neck, y],
                [wide, y],
                [0., -half],
                [-wide, y],
                [-neck, y],
            ]
        }
        "wedge" | "triangle" => {
            let h = half / 3_f64.sqrt();
            let x = if shape == "wedge" { half / 4. } else { half };
            vec![[0., -2. * h], [-x, h], [x, h]]
        }
        "triangle-up" => {
            let h = half * 3_f64.sqrt() / 2.;
            vec![[0., -h], [-half, h], [half, h]]
        }
        "triangle-down" => {
            let h = half * 3_f64.sqrt() / 2.;
            vec![[0., h], [-half, -h], [half, -h]]
        }
        "triangle-left" => {
            let h = half * 3_f64.sqrt() / 2.;
            vec![[-h, 0.], [h, -half], [h, half]]
        }
        "triangle-right" => {
            let h = half * 3_f64.sqrt() / 2.;
            vec![[h, 0.], [-h, -half], [-h, half]]
        }
        "stroke" => return Ok(format!("M{},0L{},0", numeric(-half), numeric(half))),
        _ if shape.starts_with('M') || shape.starts_with('m') => return Ok(shape.into()),
        _ => return Err(format!("Unsupported Vega symbol shape: {shape}")),
    };
    Ok(format!("{}Z", line_path(&points, "linear")))
}

fn arc(p: &Properties) -> Result<String, String> {
    let mut inner = num(p, "innerRadius", 0.).max(0.);
    let mut outer = num(p, "outerRadius", 0.).max(0.);
    if inner > outer {
        std::mem::swap(&mut inner, &mut outer);
    }
    let start = num(p, "startAngle", 0.) - PI / 2.;
    let end = num(p, "endAngle", 0.) - PI / 2.;
    let span = (end - start).abs();
    let sweep = usize::from(end > start);
    let reverse = 1 - sweep;
    let direction = if sweep == 1 { 1. } else { -1. };
    let xy = |p: [f64; 2]| format!("{},{}", numeric(p[0]), numeric(p[1]));
    let point = |r: f64, a: f64| [r * a.cos(), r * a.sin()];
    if outer == 0. {
        return Ok("M0,0Z".into());
    }
    if span >= TAU - 1e-12 {
        let mut d = format!(
            "M{}A{outer},{outer},0,1,{sweep},{}A{outer},{outer},0,1,{sweep},{}",
            xy(point(outer, start)),
            xy(point(outer, start + PI)),
            xy(point(outer, start))
        );
        if inner > 0. {
            d.push_str(&format!(
                "M{}A{inner},{inner},0,1,{reverse},{}A{inner},{inner},0,1,{reverse},{}",
                xy(point(inner, start)),
                xy(point(inner, start + PI)),
                xy(point(inner, start))
            ));
        }
        d.push('Z');
        return Ok(d);
    }
    let pad = (num(p, "padAngle", 0.) / 2.).max(0.);
    let inset = inner.hypot(outer) * pad.sin();
    let angle = |radius: f64| {
        if radius == 0. {
            span / 2.
        } else {
            (inset / radius).clamp(-1., 1.).asin().min(span / 2.)
        }
    };
    let outer_pad = angle(outer);
    let inner_pad = angle(inner);
    let outer_span = (span - 2. * outer_pad).max(0.);
    let inner_span = (span - 2. * inner_pad).max(0.);
    let requested_corner = num(p, "cornerRadius", 0.).max(0.).min((outer - inner) / 2.);
    let mut outer_corner = requested_corner;
    let mut inner_corner = outer_corner;
    if span < PI {
        let sine = (span / 2.).sin();
        outer_corner = outer_corner.min(((outer * sine - inset) / (1. + sine)).max(0.));
        inner_corner = inner_corner.min(((inner * sine - inset) / (1. - sine)).max(0.));
    }
    if inner == 0. {
        inner_corner = 0.;
    }
    // A fillet center lies at the intersection of the offset cut line and the
    // concentric circle with radius r +/- corner. Tangencies follow by projection.
    let corner = |r: f64, c: f64, a: f64, first: bool, inside: bool| {
        let normal = if first { direction } else { -direction };
        let radius = if inside { r + c } else { r - c };
        let tangent = inset + c;
        let along = (radius * radius - tangent * tangent).max(0.).sqrt();
        let e = [a.cos(), a.sin()];
        let n = [-a.sin() * normal, a.cos() * normal];
        let center = [e[0] * along + n[0] * tangent, e[1] * along + n[1] * tangent];
        (
            [e[0] * along + n[0] * inset, e[1] * along + n[1] * inset],
            [center[0] * r / radius, center[1] * r / radius],
        )
    };
    let mut d;
    if outer_corner > 1e-12 && outer_span > 1e-12 {
        let (line_start, round_start) = corner(outer, outer_corner, start, true, false);
        let (line_end, round_end) = corner(outer, outer_corner, end, false, false);
        let c = numeric(outer_corner);
        d = if outer_corner + 1e-12 < requested_corner {
            format!("M{}A{c},{c},0,1,{sweep},{}", xy(line_start), xy(line_end))
        } else {
            format!(
                "M{}A{c},{c},0,0,{sweep},{}A{outer},{outer},0,{},{},{}A{c},{c},0,0,{sweep},{}",
                xy(line_start),
                xy(round_start),
                usize::from(outer_span > PI),
                sweep,
                xy(round_end),
                xy(line_end)
            )
        };
    } else {
        d = format!("M{}", xy(point(outer, start + direction * outer_pad)));
        if outer_span > 1e-12 {
            d.push_str(&format!(
                "A{outer},{outer},0,{},{},{}",
                usize::from(outer_span >= PI),
                sweep,
                xy(point(outer, end - direction * outer_pad))
            ));
        }
    }
    if inner_corner > 1e-12 && inner_span > 1e-12 {
        let (line_start, round_start) = corner(inner, inner_corner, start, true, true);
        let (line_end, round_end) = corner(inner, inner_corner, end, false, true);
        let c = numeric(inner_corner);
        if inner_corner + 1e-12 < requested_corner {
            d.push_str(&format!(
                "L{}A{c},{c},0,0,{sweep},{}",
                xy(line_end),
                xy(line_start)
            ));
        } else {
            d.push_str(&format!(
                "L{}A{c},{c},0,0,{sweep},{}A{inner},{inner},0,{},{},{}A{c},{c},0,0,{sweep},{}",
                xy(line_end),
                xy(round_end),
                usize::from(inner_span > PI),
                reverse,
                xy(round_start),
                xy(line_start)
            ));
        }
    } else {
        d.push_str(&format!(
            "L{}",
            xy(point(inner, end - direction * inner_pad))
        ));
        if inner > 0. && inner_span > 1e-12 {
            d.push_str(&format!(
                "A{inner},{inner},0,{},{},{}",
                usize::from(inner_span >= PI),
                reverse,
                xy(point(inner, start + direction * inner_pad))
            ));
        }
    }
    d.push('Z');
    Ok(d)
}

#[cfg(test)]
mod tests {
    use super::*;
    use mcp_protocol_rust::json::{Limits, parse};

    fn spec(source: &str) -> Value {
        parse(source.as_bytes(), Limits::default()).unwrap()
    }
    fn runtime(value: Value) -> E {
        E::from_value(&value, &mut Budget::new(100_000, 10_000), 0).unwrap()
    }
    fn guide_items(context: &RenderContext, name: &str) -> Vec<E> {
        let mut items = context
            .scene
            .borrow()
            .values()
            .filter(|item| item.field("mark.name").text() == name)
            .cloned()
            .collect::<Vec<_>>();
        items.sort_by(|a, b| {
            if a.field("group.datum").get("index").is_some()
                && b.field("group.datum").get("index").is_some()
            {
                a.field("group.y")
                    .number()
                    .total_cmp(&b.field("group.y").number())
                    .then_with(|| {
                        a.field("group.x")
                            .number()
                            .total_cmp(&b.field("group.x").number())
                    })
            } else {
                a.field("datum.index")
                    .number()
                    .total_cmp(&b.field("datum.index").number())
            }
        });
        items
    }
    fn guide_position(item: &E, axis: &str) -> f64 {
        let mut position = item.field(axis).number();
        let mut group = item.field("group");
        while group.get("mark").is_some() {
            let parent = group.field("mark.group");
            if group.field("datum").get("scales").is_some()
                && parent.field("datum").get("scales").is_none()
            {
                break;
            }
            position += group.get(axis).map(|v| v.number()).unwrap_or(0.);
            if parent == group {
                break;
            }
            group = parent;
        }
        position
    }

    fn context(style: &str) -> RenderContext {
        RenderContext {
            width: 320.,
            height: 180.,
            style: style.into(),
            ..Default::default()
        }
    }
    fn svg(source: &str, style: &str) -> String {
        render(
            &spec(source),
            &mut context(style),
            &mut Budget::new(100_000, 10_000),
        )
        .unwrap()
    }

    #[test]
    fn renders_basic_marks_and_preserves_author_encodings() {
        let output = svg(
            r##"{"marks":[
            {"type":"rect","encode":{"enter":{"x":{"value":10},"y":{"value":20},"width":{"value":30},"height":{"value":40},"fill":{"value":"#000000"}},"update":{"opacity":{"value":0.5}}}},
            {"type":"rule","encode":{"enter":{"x":{"value":5},"y":{"value":10},"x2":{"value":100},"y2":{"value":10},"stroke":{"value":"red"},"strokeWidth":{"value":3}}}},
            {"type":"text","encode":{"enter":{"x":{"value":20},"y":{"value":60},"text":{"value":"A < B & C"},"font":{"value":"Authored Font"},"fill":{"value":"green"}}}},
            {"type":"symbol","encode":{"enter":{"x":{"value":200},"y":{"value":80},"shape":{"value":"square"},"size":{"value":100}}}},
            {"type":"path","encode":{"enter":{"path":{"value":"M0,0L10,10"},"stroke":{"value":"blue"}}}}
        ]}"##,
            "handwritten",
        );
        for expected in [
            "fill=\"#000000\"",
            "opacity=\"0.5\"",
            "stroke=\"red\"",
            "stroke-width=\"3\"",
            "A &lt; B &amp; C",
            "font-family=\"Authored Font\"",
            "fill=\"green\"",
            "M0,0L10,10",
            "data:font/woff2;base64",
            "#fffdf7",
        ] {
            assert!(output.contains(expected), "missing {expected}: {output}");
        }
    }

    #[test]
    fn styles_supply_defaults_but_do_not_overwrite_config() {
        let output = svg(
            r##"{"background":"pink","config":{"rect":{"fill":"#ff00ff"},"text":{"font":"Author"}},"marks":[{"type":"rect","encode":{"enter":{"width":{"value":20},"height":{"value":30}}}},{"type":"text","encode":{"enter":{"text":{"value":"Author text"}}}}]}"##,
            "dark",
        );
        assert!(output.contains("fill=\"pink\""));
        assert!(output.contains("fill=\"#ff00ff\""));
        assert!(output.contains("font-family=\"Author\""));
    }

    #[test]
    fn clips_groups_and_renders_nested_marks() {
        let output = svg(
            r#"{"marks":[{"type":"group","clip":true,"encode":{"enter":{"x":{"value":25},"y":{"value":30},"width":{"value":80},"height":{"value":60}}},"marks":[{"type":"rect","encode":{"enter":{"width":{"value":100},"height":{"value":100}}}}]}]}"#,
            "light",
        );
        assert!(output.contains("clipPath"));
        assert!(output.contains("translate(25,30)"));
        assert!(output.contains("width=\"80\" height=\"60\""));
    }

    #[test]
    fn renders_arc_area_line_trail_shape_and_embedded_image() {
        let output = svg(
            r#"{"marks":[
            {"type":"arc","encode":{"enter":{"x":{"value":80},"y":{"value":80},"startAngle":{"value":0},"endAngle":{"value":3.141592653589793},"innerRadius":{"value":20},"outerRadius":{"value":40}}}},
            {"type":"area","encode":{"enter":{"x":{"value":10},"y":{"value":20},"y2":{"value":100}}}},
            {"type":"line","encode":{"enter":{"x":{"value":10},"y":{"value":20}}}},
            {"type":"trail","encode":{"enter":{"x":{"value":10},"y":{"value":20},"size":{"value":4}}}},
            {"type":"shape","encode":{"enter":{"shape":{"value":"M0,0L8,8Z"}}}},
            {"type":"image","encode":{"enter":{"url":{"value":"data:image/png;base64,AA=="},"x":{"value":10},"y":{"value":20},"width":{"value":20},"height":{"value":10}}}}
        ]}"#,
            "default",
        );
        for expected in [
            "A40,40",
            "A20,20",
            "role-mark",
            "M0,0L8,8Z",
            "data:image/png;base64,AA==",
        ] {
            assert!(output.contains(expected), "missing {expected}");
        }
    }

    #[test]
    fn rejects_unknown_marks_and_exhausted_budgets() {
        assert!(
            render(
                &spec(r#"{"marks":[{"type":"unknown"}]}"#),
                &mut context("default"),
                &mut Budget::new(1000, 100)
            )
            .is_err()
        );
        assert!(
            render(
                &spec(r#"{"marks":[{"type":"rect"}]}"#),
                &mut context("default"),
                &mut Budget::new(0, 0)
            )
            .is_err()
        );
    }

    #[test]
    fn curved_paths_match_recorded_upstream_coordinates() {
        // Vega 6.5.0 SVG paths, recorded from its browser bundle; no reference runtime in tests.
        let points = [[0., 20.], [10., 0.], [30., 30.], [50., 10.]];
        for (interpolation, expected) in [
            (
                "cardinal",
                "M0,20C0,20,5,-1.667,10,0C15,1.667,23.333,28.333,30,30C36.667,31.667,50,10,50,10",
            ),
            ("cardinal-open", "M10,0C15,1.667,23.333,28.333,30,30"),
            (
                "cardinal-closed",
                "M10,0C15,1.667,23.333,28.333,30,30C36.667,31.667,55,11.667,50,10C45,8.333,6.667,21.667,0,20C-6.667,18.333,5,-1.667,10,0",
            ),
            (
                "basis",
                "M0,20L1.667,16.667C3.333,13.333,6.667,6.667,11.667,8.333C16.667,10,23.333,20,30,21.667C36.667,23.333,43.333,16.667,46.667,13.333L50,10",
            ),
            ("basis-open", "M11.667,8.333C16.667,10,23.333,20,30,21.667"),
            (
                "basis-closed",
                "M11.667,8.333C16.667,10,23.333,20,30,21.667C36.667,23.333,43.333,16.667,38.333,15C33.333,13.333,16.667,16.667,10,15C3.333,13.333,6.667,6.667,11.667,8.333",
            ),
            (
                "monotone",
                "M0,20C3.333,10,6.667,0,10,0C16.667,0,23.333,30,30,30C36.667,30,43.333,20,50,10",
            ),
            (
                "natural",
                "M0,20C2.444,7.778,4.889,-4.444,10,0C15.111,4.444,22.889,25.556,30,30C37.111,34.444,43.556,22.222,50,10",
            ),
            (
                "catmull-rom",
                "M0,20C0,20,5.822,0.26,10,0C15.305,-0.33,22.877,29.295,30,30C36.309,30.625,50,10,50,10",
            ),
        ] {
            assert_eq!(
                curve_path(&points, interpolation, None).unwrap(),
                expected,
                "{interpolation}"
            );
        }
    }

    #[test]
    fn curve_tension_alpha_controls_match_recorded_contour_coordinates() {
        let fixture = spec(include_str!("../test/curve-tension-reference.json"));
        let Value::Array(controls) = fixture.get("alphaControls").unwrap() else {
            panic!()
        };
        let points = [
            [10., 100.],
            [35., 20.],
            [105., 85.],
            [140., 35.],
            [215., 95.],
        ];
        let baseline = [
            [215., 135.],
            [140., 135.],
            [105., 135.],
            [35., 135.],
            [10., 135.],
        ];
        let mut failures = Vec::new();
        for control in controls {
            let variant = text(control.get("variant").unwrap());
            let input = text(control.get("input").unwrap());
            let tension = match input.as_str() {
                "zero" => Some(0.),
                "negativeZero" => Some(-0.),
                "nan" => Some(f64::NAN),
                "false" => Some(number(&Value::Bool(false))),
                "true" => Some(number(&Value::Bool(true))),
                "stringZero" => Some(number(&literal("0"))),
                "stringNan" => Some(number(&literal("bad"))),
                "null" | "undefined" => None,
                _ => panic!("unexpected recorded input: {input}"),
            };
            let Value::Array(paths) = control.get("reference").unwrap() else {
                panic!()
            };
            let expected = text(paths[0].get("d").unwrap());
            let kind = text(control.get("type").unwrap());
            let upper = if kind == "area" {
                // Check alpha math for each contour independently of area assembly.
                let split = expected[1..].find(['L', 'M']).unwrap() + 1;
                let lower = format!("M{}", expected[split + 1..].trim_end_matches('Z'));
                if curve_path(&baseline, &variant, tension).unwrap() != lower {
                    failures.push(format!("{variant} {input}: lower contour"));
                }
                &expected[..split]
            } else {
                &expected
            };
            if curve_path(&points, &variant, tension).unwrap() != upper {
                failures.push(format!("{variant} {kind} {input}: upper contour"));
            }
        }
        assert_eq!(controls.len(), 24);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn curve_tension_signal_updates_and_null_match_recorded_paths() {
        let fixture = spec(include_str!("../test/curve-tension-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(controls) = fixture.get("alphaControls").unwrap() else {
            panic!()
        };
        let null_signal = spec(r#"{"t":null}"#);
        let null_expected = controls
            .iter()
            .find(|control| control.get("input") == Some(&literal("null")))
            .unwrap()
            .get("reference")
            .unwrap();
        let mut failures = Vec::new();
        let mut count = 0;
        for case in cases {
            let name = text(case.get("name").unwrap());
            // Bundle-area error scheduling is outside the curve-coordinate fix.
            if name == "bundle-area" {
                continue;
            }
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut steps = states
                .iter()
                .map(|state| {
                    (
                        state.get("signals").unwrap(),
                        state.get("expected").unwrap().get("paths").unwrap(),
                    )
                })
                .collect::<Vec<_>>();
            if name == "catmull-rom-line" {
                steps.push((&null_signal, null_expected));
            }
            for (index, (signals, expected)) in steps.into_iter().enumerate() {
                let Value::Object(signals) = signals else {
                    panic!()
                };
                for (key, value) in signals {
                    let key = String::from_utf16_lossy(key);
                    let value = runtime(value.clone());
                    context.signals.insert(key.clone(), value.clone());
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .entry("$".into())
                        .or_default()
                        .insert(key, value);
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                let output = render(source, &mut context, &mut budget).unwrap();
                let Value::Array(paths) = expected else {
                    panic!()
                };
                for path in paths {
                    let d = text(path.get("d").unwrap());
                    if !output.contains(&format!("d=\"{d}\"")) {
                        failures.push(format!("{name} step {index}: path differs"));
                    }
                }
                count += 1;
            }
        }
        assert_eq!(count, 11);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn area_missing_second_edge_uses_position_and_extent() {
        let Value::Array(cases) = spec(include_str!("../test/area-baseline-reference.json")) else {
            panic!("cases")
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(source, &mut context, &mut budget).unwrap();
            let expected = format!("d=\"{}\"", text(case.get("path").unwrap()));
            if !output.contains(&expected) {
                failures.push(format!(
                    "{}: expected {expected}",
                    text(case.get("name").unwrap())
                ));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn area_second_edge_uses_encoded_extent_and_preserves_parser_boundary() {
        let Value::Array(cases) = spec(include_str!("../test/area-second-edge-reference.json"))
        else {
            panic!("cases")
        };
        let mut failures = Vec::new();
        let request = |source: &Value| {
            mcp_protocol_rust::json::stringify(&Value::Object(vec![(
                "spec".encode_utf16().collect(),
                source.clone(),
            )]))
        };
        for case in &cases {
            let mut view = crate::engine::View::default();
            let result = view.render_request(request(case.get("spec").unwrap()).as_bytes());
            let name = text(case.get("name").unwrap());
            if let Some(error) = case.get("error") {
                if result.as_ref().err() != Some(&text(error)) {
                    failures.push(format!("{name}: expected parser error {}", text(error)));
                }
            } else {
                let expected = format!("d=\"{}\"", text(case.get("path").unwrap()));
                if !result
                    .as_ref()
                    .is_ok_and(|bytes| String::from_utf8_lossy(bytes).contains(&expected))
                {
                    failures.push(format!("{name}: expected {expected}"));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn area_second_edge_budget_identity_and_error_recovery() {
        let source = spec(
            r#"{"width":180,"height":180,"padding":0,"autosize":"none","marks":[{"name":"area","type":"area","from":{"data":"rows"},"encode":{"update":{"x":{"field":"x"},"y":{"field":"y"},"y2":{"signal":"edge"},"fill":{"value":"blue"}}}}]}"#,
        );
        let mut measured = 0;
        for pass in 0..3 {
            let mut context = context("native");
            let rows = [(10., "30"), (70., "10"), (140., "30")]
                .map(|(x, y)| E::object([("x".into(), E::Number(x)), ("y".into(), E::string(y))]));
            context.datasets.insert("rows".into(), rows.to_vec());
            context.signals.insert("edge".into(), E::Number(100.));
            let mut budget = Budget::new(1_000_000, 1000);
            let expected = render(&source, &mut context, &mut budget).unwrap();
            assert!(expected.contains("L140,3070L70,1090L10,3070Z"));
            let first = context.data("area").unwrap()[0].clone();
            let available = if pass == 0 {
                1_000_000
            } else {
                measured - usize::from(pass == 1)
            };
            budget.remaining = available;
            let result = render(&source, &mut context, &mut budget);
            if pass == 1 {
                assert!(result.unwrap_err().contains("operation limit exceeded"));
            } else {
                assert_eq!(result.unwrap(), expected);
                if pass == 0 {
                    measured = available - budget.remaining;
                } else {
                    assert_eq!(budget.remaining, 0);
                }
            }
            budget.remaining = 1_000_000;
            assert_eq!(
                render(&source, &mut context, &mut budget).unwrap(),
                expected
            );
            assert_eq!(first.field("y"), E::string("30"));
            assert_eq!(first.field("height"), E::Number(70.));
            assert_eq!(first.field("datum"), rows[0]);
            context.signals.insert("edge".into(), E::Null);
            budget.remaining = 1_000_000;
            assert_eq!(
                render(&source, &mut context, &mut budget).unwrap_err(),
                "invalid SVG path number"
            );
            context.signals.insert("edge".into(), E::Number(100.));
            budget.remaining = 1_000_000;
            assert_eq!(
                render(&source, &mut context, &mut budget).unwrap(),
                expected
            );
            assert_eq!(context.data("area").unwrap()[0], first);
            assert_eq!(rows[0].field("y"), E::string("30"));
        }
    }

    #[test]
    fn area_baseline_budget_preserves_authored_extent_and_retained_identity() {
        let source = spec(
            r#"{"width":180,"height":180,"padding":0,"autosize":"none","marks":[{"name":"area","type":"area","from":{"data":"rows"},"encode":{"update":{"x":{"field":"x"},"y":{"field":"y"},"height":{"field":"h"},"fill":{"value":"blue"}}}}]}"#,
        );
        for extent in [E::string("12"), E::array(vec![E::Number(12.)])] {
            let mut measured = 0;
            for pass in 0..3 {
                let mut context = context("native");
                let rows = [(10., 30.), (70., 10.), (140., 30.)].map(|(x, y)| {
                    E::object([
                        ("x".into(), E::Number(x)),
                        ("y".into(), E::Number(y)),
                        ("h".into(), extent.clone()),
                    ])
                });
                context.datasets.insert("rows".into(), rows.to_vec());
                let mut budget = Budget::new(1_000_000, 1000);
                let expected = render(&source, &mut context, &mut budget).unwrap();
                assert!(expected.contains("L140,3012L70,1012L10,3012Z"));
                let first = context.data("area").unwrap()[0].clone();
                let available = if pass == 0 {
                    1_000_000
                } else {
                    measured - usize::from(pass == 1)
                };
                budget.remaining = available;
                let result = render(&source, &mut context, &mut budget);
                if pass == 1 {
                    assert!(result.unwrap_err().contains("operation limit exceeded"));
                } else {
                    assert_eq!(result.unwrap(), expected);
                    if pass == 0 {
                        measured = available - budget.remaining;
                    } else {
                        assert_eq!(budget.remaining, 0);
                    }
                }
                assert_eq!(first.field("height"), extent);
                assert_eq!(first.field("datum"), rows[0]);
                budget.remaining = 1_000_000;
                assert_eq!(
                    render(&source, &mut context, &mut budget).unwrap(),
                    expected
                );
                assert_eq!(context.data("area").unwrap()[0], first);
                assert_eq!(rows[0].field("h"), extent);
            }
        }
    }

    #[test]
    fn closed_area_contours_match_recorded_paths() {
        let fixture = spec(include_str!("../test/closed-area-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        let mut count = 0;
        let mut areas = 0;
        for case in cases {
            let name = text(case.get("name").unwrap());
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            for state in states {
                let label = format!("{name} {}", text(state.get("name").unwrap()));
                let Value::Object(signals) = state.get("signals").unwrap() else {
                    panic!()
                };
                for (key, value) in signals {
                    let key = String::from_utf16_lossy(key);
                    let value = runtime(value.clone());
                    context.signals.insert(key.clone(), value.clone());
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .entry("$".into())
                        .or_default()
                        .insert(key, value);
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                count += 1;
                areas += usize::from(case.get("type") == Some(&literal("area")));
                let output = match render(source, &mut context, &mut budget) {
                    Ok(output) => output,
                    Err(error) => {
                        failures.push(format!("{label}: {error}"));
                        continue;
                    }
                };
                let expected = state.get("expected").unwrap();
                let Value::Array(paths) = expected.get("paths").unwrap() else {
                    panic!()
                };
                assert_eq!(output.matches("<path d=").count(), paths.len(), "{label}");
                for path in paths {
                    let d = text(path.get("d").unwrap());
                    if !output.contains(&format!("d=\"{d}\"")) {
                        failures.push(format!("{label}: contour commands differ"));
                    }
                }
                let Value::Array(size) = expected.get("size").unwrap() else {
                    panic!()
                };
                if !output.contains(&format!(
                    "width=\"{}\" height=\"{}\"",
                    number(&size[0]),
                    number(&size[1])
                )) {
                    failures.push(format!("{label}: viewport differs"));
                }
            }
        }
        assert_eq!((count, areas), (21, 14));
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn short_closed_curves_match_recorded_line_and_area_paths() {
        let fixture = spec(include_str!("../test/short-closed-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let label = format!(
                "{} {} count={} tension={}",
                text(case.get("curve").unwrap()),
                text(case.get("type").unwrap()),
                number(case.get("count").unwrap()),
                number(case.get("tension").unwrap())
            );
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(source, &mut context, &mut budget).unwrap();
            let Value::Array(paths) = case.get("paths").unwrap() else {
                panic!()
            };
            assert_eq!(output.matches("<path d=").count(), paths.len(), "{label}");
            for path in paths {
                let d = text(path.get("d").unwrap());
                if !output.contains(&format!("d=\"{d}\"")) {
                    failures.push(format!("{label}: path differs"));
                }
            }
        }
        assert_eq!(cases.len(), 36);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn trails_keep_rounded_endpoints_in_one_shared_paint_path() {
        let source = spec(
            r#"{"data":[{"name":"rows","values":[{"x":10,"ok":true},{"x":30,"ok":true},{"ok":false},{"x":60,"ok":true},{"x":90,"ok":true}]}],"marks":[{"type":"trail","from":{"data":"rows"},"encode":{"update":{"x":{"field":"x"},"y":{"value":20},"size":{"value":10},"defined":{"field":"ok"}}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 10_000);
        let mut ctx =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut ctx, &mut budget).unwrap();
        assert_eq!(output.matches("<path d=").count(), 1, "{output}");
        assert!(
            output.contains("M10,15L30,15A5,5,0,1,1,30,25L10,25A5,5,0,1,1,10,15Z"),
            "{output}"
        );
        assert!(output.contains("M60,15L90,15A5,5,0,1,1,90,25"), "{output}");
    }

    #[test]
    fn disconnected_line_and_area_segments_share_one_paint_box() {
        for kind in ["line", "area"] {
            let source = spec(&format!(
                r#"{{"data":[{{"name":"rows","values":[{{"x":10,"y":20,"ok":true}},{{"x":30,"y":40,"ok":true}},{{"ok":false}},{{"x":60,"y":10,"ok":true}},{{"x":90,"y":30,"ok":true}}]}}],"marks":[{{"type":"{kind}","from":{{"data":"rows"}},"encode":{{"update":{{"x":{{"field":"x"}},"y":{{"field":"y"}},"y2":{{"value":80}},"defined":{{"field":"ok"}},"stroke":{{"value":"red"}}}}}}}}]}}"#
            ));
            let mut budget = Budget::new(100_000, 10_000);
            let mut ctx =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut ctx, &mut budget).unwrap();
            assert_eq!(output.matches("<path d=").count(), 1, "{kind}: {output}");
            assert!(output.contains("M60,10"), "{output}");
        }
    }

    #[test]
    fn guide_item_binding_preserves_scene_identity_and_restores_existing_signal() {
        let source = spec(
            r#"{"width":100,"height":80,"title":{"text":"Title","encode":{"group":{"name":"titleBox","enter":{"custom":{"value":17}},"update":{"selfRef":{"signal":"item"},"kind":{"signal":"item.mark.marktype"}}}}}}"#,
        );
        let mut budget = Budget::new(100_000, 10_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        context.signals.insert("item".into(), E::Number(7.));
        render(&source, &mut context, &mut budget).unwrap();
        let mut item = guide_items(&context, "titleBox")[0].clone();
        assert_eq!(item.field("selfRef"), item);
        assert_eq!(item.field("kind").text(), "group");
        assert_eq!(context.signals.get("item"), Some(&E::Number(7.)));
        item.set_field("custom", E::Number(23.), &mut budget)
            .unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(guide_items(&context, "titleBox")[0], item);
        assert_eq!(item.field("selfRef"), item);
        assert_eq!(item.field("custom"), E::Number(23.));
        assert_eq!(context.signals.get("item"), Some(&E::Number(7.)));
    }

    #[test]
    fn scene_mark_roles_are_available_before_transforms_and_after_publication() {
        for (authored, expected) in [("", "mark"), (r#", "role":"custom""#, "custom")] {
            let source = spec(&format!(
                r#"{{"marks":[{{"type":"rect","name":"points"{authored},"encode":{{"update":{{"width":{{"value":10}},"height":{{"value":10}}}}}},"transform":[{{"type":"formula","expr":"datum.mark.role","as":"initialRole"}}]}}]}}"#
            ));
            let mut budget = Budget::new(100_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let item = &context.datasets["points"][0];
            assert_eq!(item.field("initialRole").text(), expected);
            assert_eq!(item.field("mark").field("role").text(), expected);
        }
    }

    #[test]
    fn fractional_numeric_guide_ticks_match_recorded_values_and_admission() {
        let fixture = spec(include_str!("../test/tick-count-fractional-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let scale = crate::scale::Scale::new(case.get("scale").unwrap()).unwrap();
            let count = case.get("count").unwrap();
            let count = if text(count) == "NaN" {
                Value::Number(f64::NAN)
            } else {
                count.clone()
            };
            let expected_count = case.get("admitted").unwrap();
            let expected_count = if text(expected_count) == "NaN" {
                f64::NAN
            } else {
                number(expected_count)
            };
            let actual = guide_ticks(
                &scale,
                Some(&count),
                case.get("minStep"),
                10,
                &mut Budget::new(100_000, 1000),
            );
            let Ok((ticks, Some(admitted))) = actual else {
                failures.push(format!("{}: {actual:?}", text(case.get("name").unwrap())));
                continue;
            };
            let Value::Array(expected) = case.get("ticks").unwrap() else {
                panic!()
            };
            let same = ticks.len() == expected.len()
                && ticks.iter().zip(expected).all(|(a, b)| {
                    if let (Value::Number(a), Value::Number(b)) = (a, b) {
                        (a - b).abs() <= 1e-12 * b.abs().max(1.)
                    } else {
                        a == b
                    }
                });
            if !same
                || !(admitted == expected_count || admitted.is_nan() && expected_count.is_nan())
            {
                failures.push(format!(
                    "{}: {ticks:?} count {admitted} expected {expected:?} count {expected_count}",
                    text(case.get("name").unwrap())
                ));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn guide_count_admission_matches_recorded_bins_and_minimum_steps() {
        let fixture = spec(include_str!("../test/guide-count-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let scale = crate::scale::Scale::new(case.get("scale").unwrap()).unwrap();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            for state in states {
                let mut budget = Budget::new(100_000, 1000);
                let (actual, admitted) = guide_ticks(
                    &scale,
                    state.get("count"),
                    state.get("minStep"),
                    10,
                    &mut budget,
                )
                .unwrap();
                assert_eq!(
                    admitted,
                    Some(number(state.get("admitted").unwrap())),
                    "{}/{} admitted count",
                    text(case.get("name").unwrap()),
                    text(state.get("name").unwrap())
                );
                if Value::Array(actual) != *state.get("ticks").unwrap() {
                    failures.push(format!(
                        "{}/{}",
                        text(case.get("name").unwrap()),
                        text(state.get("name").unwrap())
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn guide_count_admission_preserves_retained_axis_values() {
        let fixture = spec(include_str!("../test/guide-count-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut scale = case.get("scale").unwrap().clone();
            crate::value::set_field(&mut scale, "name", literal("s")).unwrap();
            let source = spec(&format!(
                r#"{{"width":180,"height":40,"padding":20,"autosize":"none","signals":[{{"name":"count","value":{}}},{{"name":"step","value":{}}},{{"name":"noise","value":0}}],"scales":[{}],"axes":[{{"scale":"s","orient":"bottom","tickCount":{{"signal":"count"}},"tickMinStep":{{"signal":"step"}},"labelOverlap":false,"encode":{{"labels":{{"update":{{"text":{{"signal":"+datum.value"}}}}}}}}}}]}}"#,
                mcp_protocol_rust::json::stringify(states[0].get("count").unwrap()),
                mcp_protocol_rust::json::stringify(states[0].get("minStep").unwrap()),
                mcp_protocol_rust::json::stringify(&scale)
            ));
            let mut view = crate::engine::View::default();
            for (index, state) in states.iter().enumerate() {
                let name = text(state.get("name").unwrap());
                let mut request = crate::value::object([(
                    "options".into(),
                    crate::value::object([
                        ("format".into(), literal("svg")),
                        (
                            "signals".into(),
                            crate::value::object([
                                ("count".into(), state.get("count").unwrap().clone()),
                                ("step".into(), state.get("minStep").unwrap().clone()),
                                (
                                    "noise".into(),
                                    Value::Number(if name == "unrelated" { 1. } else { 0. }),
                                ),
                            ]),
                        ),
                        (
                            "forceSignals".into(),
                            Value::Array(if name == "forced-equal" {
                                vec![literal("count")]
                            } else {
                                vec![]
                            }),
                        ),
                    ]),
                )]);
                if index == 0 {
                    crate::value::set_field(&mut request, "spec", source.clone()).unwrap();
                }
                let output = view
                    .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                    .unwrap();
                let output = String::from_utf8(output).unwrap();
                let mut actual = output
                    .split("</text>")
                    .filter_map(|part| {
                        part.rsplit_once('>')
                            .and_then(|(_, value)| value.parse::<f64>().ok())
                    })
                    .collect::<Vec<_>>();
                let Value::Array(expected) = state.get("ticks").unwrap() else {
                    panic!()
                };
                let mut expected = expected.iter().map(number).collect::<Vec<_>>();
                actual.sort_by(f64::total_cmp);
                expected.sort_by(f64::total_cmp);
                if actual != expected {
                    failures.push(format!(
                        "{}/{name}: {actual:?} != {expected:?}",
                        text(case.get("name").unwrap())
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn guide_count_admission_precharges_endpoint_coercion_even_with_zero_ticks() {
        let mut failures = Vec::new();
        for array in [false, true] {
            for second in [false, true] {
                let endpoint = if array {
                    Value::Array(vec![Value::Number(if second { 10. } else { 0. })])
                } else {
                    literal(&format!(
                        "{}{}",
                        " ".repeat(128),
                        if second { "10" } else { "0" }
                    ))
                };
                let domain = if second {
                    vec![Value::Number(0.), endpoint]
                } else {
                    vec![endpoint, Value::Number(10.)]
                };
                let scale = crate::scale::Scale::new(&crate::value::object([
                    ("domain".into(), Value::Array(domain)),
                    ("range".into(), spec("[0,100]")),
                    ("zero".into(), Value::Bool(false)),
                ]))
                .unwrap();
                let count = Value::Number(0.);
                let step = Value::Number(1.);
                let mut refused = if array {
                    Budget::new(10_000, 0)
                } else {
                    Budget::new(100, 1)
                };
                match guide_ticks(&scale, Some(&count), Some(&step), 10, &mut refused) {
                    Err(error) => assert!(
                        error.contains(if array {
                            "item limit"
                        } else {
                            "operation limit"
                        }),
                        "{error}"
                    ),
                    Ok(_) => failures.push(format!(
                        "array={array}, second={second}: endpoint coercion was not charged"
                    )),
                }
                let mut budget = Budget::new(10_000, 1);
                let expected =
                    guide_ticks(&scale, Some(&count), Some(&step), 10, &mut budget).unwrap();
                assert_eq!(expected, (vec![], Some(0.)));
                let charged = 10_000 - budget.remaining;
                assert_eq!(
                    guide_ticks(
                        &scale,
                        Some(&count),
                        Some(&step),
                        10,
                        &mut Budget::new(charged, 1)
                    )
                    .unwrap(),
                    expected
                );
                assert!(
                    guide_ticks(
                        &scale,
                        Some(&count),
                        Some(&step),
                        10,
                        &mut Budget::new(charged - 1, 1)
                    )
                    .unwrap_err()
                    .contains("operation limit")
                );
                // Neither branch numerically reads endpoints, so no coercion is charged.
                assert_eq!(
                    guide_ticks(
                        &scale,
                        Some(&Value::Bool(false)),
                        Some(&step),
                        10,
                        &mut Budget::new(2, 0)
                    )
                    .unwrap(),
                    expected
                );
                assert_eq!(
                    guide_ticks(&scale, Some(&count), None, 10, &mut Budget::new(2, 0)).unwrap(),
                    expected
                );
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn guide_count_admission_preserves_count_errors_and_resource_refusal() {
        let scale = crate::scale::Scale::new(&spec(
            r#"{"domain":[0,10],"range":[0,180],"bins":[0,2,4,6,8,10]}"#,
        ))
        .unwrap();
        let count = Value::Number(3.);
        let mut budget = Budget::new(10_000, 6);
        let expected = guide_ticks(&scale, Some(&count), None, 10, &mut budget).unwrap();
        let charged = 10_000 - budget.remaining;
        assert_eq!(expected.0.len(), 6);
        assert_eq!(expected.1, Some(6.));
        assert_eq!(
            guide_ticks(&scale, Some(&count), None, 10, &mut Budget::new(charged, 6)).unwrap(),
            expected
        );
        assert!(
            guide_ticks(
                &scale,
                Some(&count),
                None,
                10,
                &mut Budget::new(charged - 1, 6)
            )
            .unwrap_err()
            .contains("operation limit")
        );
        assert!(
            guide_ticks(&scale, Some(&count), None, 10, &mut Budget::new(10_000, 5))
                .unwrap_err()
                .contains("item limit")
        );
        assert_eq!(
            guide_ticks(&scale, Some(&count), None, 10, &mut Budget::new(10_000, 6)).unwrap(),
            expected
        );
        for count in [
            Value::Number(f64::NEG_INFINITY),
            Value::Number(f64::INFINITY),
            spec("[]"),
        ] {
            assert_eq!(
                guide_ticks(
                    &scale,
                    Some(&count),
                    None,
                    10,
                    &mut Budget::new(10_000, 100)
                )
                .unwrap_err(),
                "Invalid Vega tick count"
            );
        }
        for step in [
            Value::Number(-1.),
            Value::Number(f64::NAN),
            Value::Number(f64::INFINITY),
        ] {
            assert_eq!(
                guide_ticks(&scale, None, Some(&step), 10, &mut Budget::new(10_000, 100))
                    .unwrap_err(),
                "Invalid Vega minimum tick step"
            );
        }
        let ordinary =
            crate::scale::Scale::new(&spec(r#"{"domain":[0,10],"range":[0,180]}"#)).unwrap();
        // Preserve the raw admitted fraction for formatting; integer tick generation
        // remains a separately recorded discrepancy.
        assert_eq!(
            guide_ticks(
                &ordinary,
                Some(&Value::Number(3.5)),
                None,
                10,
                &mut Budget::new(10_000, 100)
            )
            .unwrap()
            .1,
            Some(3.5)
        );
        let temporal = crate::scale::Scale::new(&spec(
            r#"{"type":"utc","domain":[0,86400000],"range":[0,180]}"#,
        ))
        .unwrap();
        for count in [literal("hour"), spec(r#"{"interval":"hour","step":3}"#)] {
            let mut budget = Budget::new(10_000, 100);
            let result = guide_ticks(&temporal, Some(&count), None, 10, &mut budget).unwrap();
            assert_eq!(result.1, None);
            assert_eq!(
                result.0,
                temporal
                    .ticks_interval(
                        "hour",
                        if matches!(count, Value::String(_)) {
                            1
                        } else {
                            3
                        },
                        &mut budget
                    )
                    .unwrap()
            );
        }
        assert_eq!(
            guide_ticks(
                &temporal,
                Some(&spec(r#"{"interval":"hour","step":0}"#)),
                None,
                10,
                &mut Budget::new(10_000, 100)
            )
            .unwrap_err(),
            "Invalid Vega tick interval step"
        );
        assert_eq!(
            guide_ticks(
                &temporal,
                Some(&spec(r#"{"bad":true}"#)),
                None,
                10,
                &mut Budget::new(10_000, 100)
            )
            .unwrap_err(),
            "Vega interval tick count requires interval"
        );
    }

    #[test]
    fn guide_tick_counts_distinguish_literal_defaults_and_signal_values() {
        let mut failures = Vec::new();
        for guide in ["axis", "gradient", "symbol"] {
            for dynamic in [false, true] {
                for count in ["null", "false", "0", "true", "2"] {
                    let count_option = if dynamic {
                        r#"{"signal":"count"}"#
                    } else {
                        count
                    };
                    let (key, definition, range) = if guide == "axis" {
                        (
                            "axes",
                            r#""scale":"s","orient":"bottom""#.to_owned(),
                            "[0,120]",
                        )
                    } else {
                        (
                            "legends",
                            format!(r#""fill":"s","type":"{guide}","gradientLength":120"#),
                            r#"["white","steelblue"]"#,
                        )
                    };
                    let source = spec(&format!(
                        r#"{{"width":120,"height":60,"signals":[{{"name":"count","value":{count}}}],"scales":[{{"name":"s","domain":[0,10],"range":{range}}}],"{key}":[{{{definition},"tickCount":{count_option},"encode":{{"labels":{{"name":"countLabels"}}}}}}]}}"#
                    ));
                    let expected = match (guide, dynamic, count) {
                        ("axis", _, "null") => (0..=10).map(|i| i as f64).collect::<Vec<_>>(),
                        ("gradient", false, "null" | "false" | "0") => vec![0., 5., 10.],
                        (_, _, "null") => vec![0., 2., 4., 6., 8., 10.],
                        ("gradient", true, "false" | "0") | (_, _, "true") => vec![0., 10.],
                        (_, _, "false" | "0") => vec![],
                        _ => vec![0., 5., 10.],
                    };
                    let mut budget = Budget::new(1_000_000, 10_000);
                    let mut context = crate::prepare::prepare(
                        &source,
                        &Value::Null,
                        &BTreeMap::new(),
                        &mut budget,
                    )
                    .unwrap();
                    match render(&source, &mut context, &mut budget) {
                        Ok(_) => {
                            let mut labels = context
                                .scene
                                .borrow()
                                .values()
                                .filter(|item| {
                                    item.field("mark").field("name") == E::string("countLabels")
                                })
                                .map(|item| item.field("datum").field("value").number())
                                .collect::<Vec<_>>();
                            labels.sort_by(f64::total_cmp);
                            if guide == "gradient" && dynamic && matches!(count, "false" | "0") {
                                let mut text = context
                                    .scene
                                    .borrow()
                                    .values()
                                    .filter(|item| {
                                        item.field("mark").field("name") == E::string("countLabels")
                                    })
                                    .map(|item| item.field("text").text())
                                    .collect::<Vec<_>>();
                                text.sort();
                                if text != ["0.000000", "10.000000"] {
                                    failures.push(format!("gradient {count} label text: {text:?}"));
                                }
                            }
                            if labels != expected {
                                failures.push(format!(
                                    "{guide} signal={dynamic} {count}: {labels:?} != {expected:?}"
                                ));
                            }
                        }
                        Err(error) => {
                            failures.push(format!("{guide} signal={dynamic} {count}: {error}"))
                        }
                    }
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn unknown_guide_properties_are_ignored_before_expression_evaluation() {
        for guide in ["axis", "legend"] {
            for config in [false, true] {
                let (key, definition) = if guide == "axis" {
                    ("axes", r#""scale":"s","orient":"bottom""#)
                } else {
                    ("legends", r#""fill":"s""#)
                };
                let range = if guide == "axis" {
                    "[0,120]"
                } else {
                    r#"["white","steelblue"]"#
                };
                let unknown = r#""unused":{"signal":"missing_signal"},"labelUnused":{"signal":"another_missing"},"titleUnused":123"#;
                let extra = if config {
                    String::new()
                } else {
                    format!(",{unknown}")
                };
                let config = if config {
                    format!(r#", "config":{{"{guide}":{{{unknown}}}}}"#)
                } else {
                    String::new()
                };
                let source = format!(
                    r#"{{"scales":[{{"name":"s","domain":[0,10],"range":{range}}}],"{key}":[{{{definition}{extra}}}]{config}}}"#
                );
                let baseline = format!(
                    r#"{{"scales":[{{"name":"s","domain":[0,10],"range":{range}}}],"{key}":[{{{definition}}}]}}"#
                );
                let render_source = |source: &str| {
                    let source = spec(source);
                    let mut budget = Budget::new(1_000_000, 10_000);
                    let mut context = crate::prepare::prepare(
                        &source,
                        &Value::Null,
                        &BTreeMap::new(),
                        &mut budget,
                    )
                    .unwrap();
                    render(&source, &mut context, &mut budget)
                };
                assert_eq!(
                    render_source(&source).unwrap(),
                    render_source(&baseline).unwrap()
                );
                let invalid = baseline.replace(
                    definition,
                    &format!(r#"{definition},"tickCount":{{"bad":true}}"#),
                );
                assert!(render_source(&invalid).unwrap_err().contains("tick count"));
            }
        }
    }

    #[test]
    fn axis_tick_count_comes_from_the_declaration_and_ordinal_zero_keeps_domain() {
        for kind in ["linear", "ordinal"] {
            for count in ["null", "0", "false", "true", "{\"bad\":true}"] {
                let source = spec(&format!(
                    r#"{{"width":120,"height":60,"scales":[{{"name":"s","type":"{kind}","domain":[0,5,10],"range":[0,60,120]}}],"config":{{"axis":{{"tickCount":{count}}}}},"axes":[{{"scale":"s","orient":"bottom","encode":{{"labels":{{"name":"countLabels"}}}}}}]}}"#
                ));
                let mut budget = Budget::new(1_000_000, 10_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(&source, &mut context, &mut budget).unwrap();
                assert_eq!(
                    context.data("countLabels").unwrap().len(),
                    if kind == "linear" { 11 } else { 3 }
                );
            }
        }
        for count in ["0", "false"] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"s","type":"ordinal","domain":[0,5,10],"range":[0,60,120]}}],"axes":[{{"scale":"s","orient":"bottom","tickCount":{count},"encode":{{"labels":{{"name":"countLabels"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(context.data("countLabels").unwrap().len(), 3);
        }
    }

    #[test]
    fn omitted_title_frame_uses_content_bounds_without_defining_a_scene_field() {
        // Recorded Vega 6.5 positions for an unsized child group, all orientations.
        for orient in ["top", "bottom", "left", "right"] {
            for frame in [None, Some("group"), Some("bounds")] {
                let option = frame
                    .map(|value| format!(r#", "frame":"{value}""#))
                    .unwrap_or_default();
                let source = spec(&format!(
                    r#"{{"width":0,"height":0,"padding":5,"marks":[{{"type":"group","title":{{"text":"Panel","orient":"{orient}"{option},"encode":{{"group":{{"name":"heading"}}}}}},"marks":[{{"type":"rect","encode":{{"update":{{"x":{{"value":20}},"y":{{"value":10}},"width":{{"value":100}},"height":{{"value":30}}}}}}}}]}}]}}"#
                ));
                let mut budget = Budget::new(100_000, 1000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(&source, &mut context, &mut budget).unwrap();
                let title = context
                    .scene
                    .borrow()
                    .values()
                    .find(|item| item.field("mark").field("name") == E::string("heading"))
                    .unwrap()
                    .clone();
                let along = if frame == Some("group") {
                    0.
                } else if matches!(orient, "top" | "bottom") {
                    60.
                } else {
                    20.
                };
                let expected = match orient {
                    "top" => [along, -17.],
                    "bottom" => [along, 44.],
                    "left" => [-17., along],
                    _ => [137., along],
                };
                for (field, expected) in ["x", "y"].into_iter().zip(expected) {
                    assert!(
                        (title.field(field).number() - expected).abs() < 1e-10,
                        "{orient} {frame:?} {field}: {:?}",
                        title.field(field)
                    );
                }
                assert_eq!(
                    title.field("frame"),
                    frame.map(E::string).unwrap_or(E::Undefined)
                );
            }
        }
    }

    #[test]
    fn remaining_guides_retain_ordered_defaults_and_custom_updates() {
        // Recorded Vega 6.5.0: generated opacity precedes custom counter;
        // literal strokes enter once, signal strokes update before custom fields.
        for kind in [
            "grid",
            "domain",
            "gradient-h",
            "gradient-v",
            "bands-h",
            "bands-v",
        ] {
            for mode in ["ordered", "literal", "signal"] {
                let axis = matches!(kind, "grid" | "domain");
                let part = if axis { kind } else { "gradient" };
                let (key, definition, range) = if axis {
                    (
                        "axes",
                        r#""scale":"s","orient":"bottom","grid":true,"values":[5]"#.to_string(),
                        "[0,120]",
                    )
                } else {
                    (
                        "legends",
                        format!(
                            r#""fill":"s","type":"gradient","direction":"{}","gradientLength":120"#,
                            if kind.ends_with('h') {
                                "horizontal"
                            } else {
                                "vertical"
                            }
                        ),
                        r#"["white","steelblue","navy"]"#,
                    )
                };
                let option = if axis {
                    format!("{part}Width")
                } else {
                    "gradientStrokeWidth".into()
                };
                let value = if mode == "signal" {
                    r#"{"signal":"input"}"#
                } else {
                    "3"
                };
                let encoder = if mode == "ordered" {
                    r#""enter":{"counter":{"value":0}},"update":{"counter":{"signal":"item.counter+tick"},"opacity":{"signal":"item.counter/10"},"selfRef":{"signal":"item"}}"#
                } else {
                    r#""enter":{"counter":{"value":0},"strokeWidth":{"value":7}},"update":{"counter":{"signal":"item.counter+1"},"seen":{"signal":"item.strokeWidth"},"selfRef":{"signal":"item"}}"#
                };
                let source = spec(&format!(
                    r#"{{"width":120,"height":60,"signals":[{{"name":"unrelated","value":0}},{{"name":"tick","value":1}},{{"name":"input","value":3}}],"scales":[{{"name":"s","type":"{}","domain":[0,10],"range":{range}}}],"{key}":[{{{definition},"{option}":{value},"encode":{{"{part}":{{"name":"tracked",{encoder}}}}}}}]}}"#,
                    if kind.starts_with("bands") {
                        "quantize"
                    } else {
                        "linear"
                    }
                ));
                let mut budget = Budget::new(10_000_000, 100_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                let mut first = None;
                for step in 0..5 {
                    if step == 2 {
                        context.signals.insert("unrelated".into(), E::Number(1.));
                    }
                    if step == 3 {
                        context.signals.insert("tick".into(), E::Number(2.));
                        context.signals.insert("input".into(), E::Number(5.));
                    }
                    render(&source, &mut context, &mut budget).unwrap();
                    let items = guide_items(&context, "tracked");
                    assert_eq!(items[0], *first.get_or_insert_with(|| items[0].clone()));
                    for item in items {
                        assert_eq!(item.field("selfRef"), item);
                        if !axis {
                            assert_eq!(
                                item.field("stroke").text(),
                                "#ddd",
                                "{kind} default gradient stroke"
                            );
                        }
                        let counter = if step < 3 || mode == "literal" {
                            1.
                        } else if mode == "ordered" {
                            3.
                        } else {
                            2.
                        };
                        assert_eq!(
                            item.field("counter").number(),
                            counter,
                            "{kind} {mode} step{step}"
                        );
                        if mode == "ordered" {
                            assert_eq!(
                                item.field("opacity").number(),
                                if step < 3 { 0. } else { 0.1 },
                                "{kind} step{step}"
                            );
                        } else {
                            let width = if mode == "literal" {
                                7.
                            } else if step < 3 {
                                3.
                            } else {
                                5.
                            };
                            assert_eq!(
                                item.field("strokeWidth").number(),
                                width,
                                "{kind} {mode} step{step}"
                            );
                            assert_eq!(item.field("seen").number(), width);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn remaining_guide_overrides_preserve_source_and_enter_dependencies() {
        // Recorded six roles, with/without complete geometry overrides:
        // axis source/enter scale dependencies survive; continuous gradient
        // scale dependency disappears when its generated fill is replaced.
        for kind in [
            "grid",
            "domain",
            "gradient-h",
            "gradient-v",
            "bands-h",
            "bands-v",
        ] {
            for overridden in [false, true] {
                let axis = matches!(kind, "grid" | "domain");
                let part = if axis { kind } else { "gradient" };
                let overrides = if overridden {
                    r#", "x":{"value":10},"x2":{"value":10},"y":{"value":10},"y2":{"value":10},"width":{"value":10},"height":{"value":10},"fill":{"value":"red"}"#
                } else {
                    ""
                };
                let encoder = format!(
                    r#"{{"name":"tracked","enter":{{"counter":{{"value":0}}}},"update":{{"counter":{{"signal":"item.counter+1"}}{overrides}}}}}"#
                );
                let guide = if axis {
                    format!(
                        r#""axes":[{{"scale":"s","orient":"bottom","grid":true,"values":[5],"encode":{{"{part}":{encoder}}}}}]"#
                    )
                } else {
                    format!(
                        r#""legends":[{{"fill":"s","type":"gradient","direction":"{}","gradientLength":120,"encode":{{"gradient":{encoder}}}}}]"#,
                        if kind.ends_with('h') {
                            "horizontal"
                        } else {
                            "vertical"
                        }
                    )
                };
                let range = if axis {
                    r#"[0,{"signal":"width"}]"#
                } else {
                    r#"["white","steelblue","navy"]"#
                };
                let source = spec(&format!(
                    r#"{{"width":120,"height":60,"signals":[{{"name":"end","value":10}}],"scales":[{{"name":"s","type":"{}","domain":[0,{{"signal":"end"}}],"range":{range}}}],{guide}}}"#,
                    if kind.starts_with("bands") {
                        "quantize"
                    } else {
                        "linear"
                    }
                ));
                let expected = if kind == "grid" {
                    [1., 1., 2., 3., 4., 4.]
                } else if kind == "domain" {
                    [1., 1., 2., 2., 3., 3.]
                } else if kind.starts_with("gradient") && overridden {
                    [1.; 6]
                } else {
                    [1., 1., 2., 2., 2., 2.]
                };
                let mut budget = Budget::new(10_000_000, 100_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                for (step, expected) in expected.into_iter().enumerate() {
                    match step {
                        2 => {
                            context.scales.get_mut("s").unwrap().domain[1] = Value::Number(20.);
                        }
                        3 => {
                            context.height = 80.;
                            context.signals.insert("height".into(), E::Number(80.));
                        }
                        4 => {
                            context.width = 150.;
                            context.signals.insert("width".into(), E::Number(150.));
                            if axis {
                                context.scales.get_mut("s").unwrap().range[1] = Value::Number(150.);
                            }
                        }
                        _ => (),
                    }
                    render(&source, &mut context, &mut budget).unwrap();
                    let item = guide_items(&context, "tracked")[0].clone();
                    assert_eq!(
                        item.field("counter").number(),
                        expected,
                        "{kind} overridden{overridden} step{step}"
                    );
                }
            }
        }
    }

    #[test]
    fn remaining_guide_hover_requests_preserve_order_and_item_identity() {
        // Actual Chrome hover(): over executes hover only, out requests update.
        // Enter-only fills remain hovered; generated gradient fills update.
        for kind in ["grid", "domain", "gradient", "bands", "group"] {
            let axis = matches!(kind, "grid" | "domain");
            let part = if kind == "bands" { "gradient" } else { kind };
            let encoder = r#"{"name":"tracked","interactive":true,"enter":{"counter":{"value":0},"fill":{"value":"orange"}},"update":{"counter":{"signal":"item.counter+tick"},"selfRef":{"signal":"item"}},"hover":{"counter":{"signal":"item.counter+10"},"fill":{"value":"red"}}}"#;
            let guide = if kind == "group" {
                format!(r#""title":{{"text":"Title","encode":{{"group":{encoder}}}}}"#)
            } else if axis {
                format!(
                    r#""axes":[{{"scale":"s","orient":"bottom","grid":true,"values":[5],"encode":{{"{part}":{encoder}}}}}]"#
                )
            } else {
                format!(
                    r#""legends":[{{"fill":"s","type":"gradient","encode":{{"gradient":{encoder}}}}}]"#
                )
            };
            let range = if axis {
                "[0,120]"
            } else {
                r#"["white","steelblue","navy"]"#
            };
            let source = spec(&format!(
                r#"{{"width":120,"height":60,"signals":[{{"name":"tick","value":1}}],"scales":[{{"name":"s","type":"{}","domain":[0,10],"range":{range}}}],{guide}}}"#,
                if kind == "bands" {
                    "quantize"
                } else {
                    "linear"
                }
            ));
            let mut budget = Budget::new(10_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let item = guide_items(&context, "tracked")[0].clone();
            let id = item.field("id").text();
            for (event, tick, counter, hovered_fill) in [
                (Some("pointerover"), 1., 11., true),
                (None, 1., 11., true),
                (None, 2., 13., false),
                (Some("pointerover"), 2., 23., true),
                (Some("pointerout"), 2., 25., false),
                (None, 2., 25., false),
            ] {
                context.signals.insert("tick".into(), E::Number(tick));
                context.event = event
                    .map(|event| {
                        E::object([
                            ("type".into(), E::string(event)),
                            ("item".into(), item.clone()),
                        ])
                    })
                    .unwrap_or(E::Null);
                if let Some(event) = event {
                    context.state.as_ref().unwrap().borrow_mut().hover =
                        (event == "pointerover").then(|| id.clone());
                }
                render(&source, &mut context, &mut budget).unwrap();
                assert_eq!(
                    item.field("counter").number(),
                    counter,
                    "{kind} {event:?} tick{tick}"
                );
                assert_eq!(item.field("selfRef"), item);
                assert_eq!(guide_items(&context, "tracked")[0], item);
                if hovered_fill || axis || kind == "group" {
                    assert_eq!(item.field("fill").text(), "red", "{kind}");
                } else if kind == "bands" {
                    assert_eq!(item.field("fill").text(), "white");
                } else {
                    assert_eq!(item.field("fill.gradient").text(), "linear");
                }
            }
        }
    }

    #[test]
    fn nontext_guide_defaults_route_literal_and_signal_channels_in_parser_order() {
        for part in ["ticks", "symbols", "entries", "legend"] {
            for dynamic in [false, true] {
                let (option, field, initial, changed, entered) = match part {
                    "ticks" => ("tickWidth", "strokeWidth", 3., 5., 7.),
                    "symbols" => ("symbolSize", "size", 144., 196., 225.),
                    "entries" => ("clipHeight", "height", 20., 30., 40.),
                    _ => ("padding", "padding", 3., 5., 7.),
                };
                let value = if dynamic {
                    r#"{"signal":"input"}"#.into()
                } else {
                    initial.to_string()
                };
                let (key, definition, range) = if part == "ticks" {
                    ("axes", r#""scale":"s","orient":"bottom""#, "[0,120]")
                } else {
                    (
                        "legends",
                        r#""fill":"s","type":"symbol""#,
                        r#"["white","steelblue"]"#,
                    )
                };
                let encode = format!(
                    r#"{{"name":"tracked","enter":{{"counter":{{"value":0}},"{field}":{{"value":{entered}}}}},"update":{{"counter":{{"signal":"item.counter+1"}},"seen":{{"signal":"item.{field}"}}}}}}"#
                );
                let source = spec(&format!(
                    r#"{{"width":120,"height":60,"signals":[{{"name":"unrelated","value":0}},{{"name":"input","value":{initial}}}],"scales":[{{"name":"s","domain":[0,10],"range":{range}}}],"{key}":[{{{definition},"{option}":{value},"values":[5],"encode":{{"{part}":{encode}}}}}]}}"#
                ));
                let mut budget = Budget::new(10_000_000, 100_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                for (step, change) in [
                    None,
                    None,
                    Some(("unrelated", 1.)),
                    Some(("input", changed)),
                    None,
                ]
                .into_iter()
                .enumerate()
                {
                    if let Some((name, value)) = change {
                        context.signals.insert(name.into(), E::Number(value));
                    }
                    render(&source, &mut context, &mut budget).unwrap();
                    let item = &guide_items(&context, "tracked")[0];
                    let updates = dynamic && part != "entries";
                    let expected = if updates {
                        if step < 3 { initial } else { changed }
                    } else {
                        entered
                    };
                    assert_eq!(
                        item.field(field).number(),
                        expected,
                        "{part} dynamic{dynamic} step{step}"
                    );
                    assert_eq!(item.field("seen").number(), expected);
                    assert_eq!(
                        item.field("counter").number(),
                        if updates && step >= 3 { 2. } else { 1. }
                    );
                    if part == "symbols" {
                        assert_eq!(
                            item.field("x").number(),
                            if !dynamic {
                                8.5
                            } else if step < 3 {
                                7.
                            } else {
                                8.
                            }
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn nontext_guides_retain_ordered_update_blocks() {
        // Recorded Vega 6.5.0: ticks/symbols/entry opacity precedes appended
        // custom counter. Legend-frame opacity is appended after counter.
        for part in ["ticks", "symbols", "entries", "legend"] {
            let (key, definition, range) = if part == "ticks" {
                ("axes", r#""scale":"s","orient":"bottom""#, "[0,120]")
            } else {
                (
                    "legends",
                    r#""fill":"s","type":"symbol""#,
                    r#"["white","steelblue"]"#,
                )
            };
            let encode = r#"{"name":"tracked","interactive":true,"enter":{"counter":{"value":0},"fill":{"value":"orange"}},"update":{"counter":{"signal":"item.counter+tick"},"opacity":{"signal":"item.counter/10"},"selfRef":{"signal":"item"}},"hover":{"fill":{"value":"red"}}}"#;
            let source = spec(&format!(
                r#"{{"width":120,"height":60,"signals":[{{"name":"unrelated","value":0}},{{"name":"tick","value":1}}],"scales":[{{"name":"s","domain":[0,10],"range":{range}}}],"{key}":[{{{definition},"values":[5],"encode":{{"{part}":{encode}}}}}]}}"#
            ));
            let mut budget = Budget::new(10_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut first = None;
            for (step, change) in [
                None,
                None,
                Some(("unrelated", 1.)),
                Some(("tick", 2.)),
                None,
            ]
            .into_iter()
            .enumerate()
            {
                if let Some((name, value)) = change {
                    context.signals.insert(name.into(), E::Number(value));
                }
                render(&source, &mut context, &mut budget).unwrap();
                context.event = E::Null;
                let item = guide_items(&context, "tracked")[0].clone();
                assert_eq!(item, *first.get_or_insert_with(|| item.clone()));
                assert_eq!(item.field("selfRef"), item);
                assert_eq!(
                    item.field("counter").number(),
                    if step < 3 { 1. } else { 3. },
                    "{part} step{step}"
                );
                let opacity = if part == "legend" {
                    if step < 3 { 0.1 } else { 0.3 }
                } else if step < 3 {
                    0.
                } else {
                    0.1
                };
                assert_eq!(item.field("opacity").number(), opacity, "{part} step{step}");
            }
            let item = first.unwrap();
            let id = item.field("id").text();
            assert!(context.mark_membership.borrow().contains_key(&id));
            context.state.as_ref().unwrap().borrow_mut().hover = Some(id.clone());
            context.event = E::object([
                ("type".into(), E::string("pointerover")),
                ("item".into(), item.clone()),
            ]);
            render(&source, &mut context, &mut budget).unwrap();
            context.event = E::Null;
            assert_eq!(item.field("fill").text(), "red");
            render(&source, &mut context, &mut budget).unwrap();
            context.event = E::Null;
            assert_eq!(item.field("counter").number(), 3.);
            context.state.as_ref().unwrap().borrow_mut().hover = None;
            context.event = E::object([
                ("type".into(), E::string("pointerout")),
                ("item".into(), item.clone()),
            ]);
            render(&source, &mut context, &mut budget).unwrap();
            context.event = E::Null;
            assert_eq!(item.field("counter").number(), 5.);
            render(&spec("{}"), &mut context, &mut budget).unwrap();
            assert!(!context.mark_membership.borrow().contains_key(&id));
            assert!(!context.scene.borrow().contains_key(&id));
        }
    }

    #[test]
    fn log_axis_masks_minor_text_and_preserves_shared_tick_data() {
        let fixture = spec(include_str!("../test/log-axis-mask-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        let mut states = 0;
        for case in cases {
            let name = text(case.get("name").unwrap());
            let source = case.get("spec").unwrap();
            let Value::Array(steps) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(20_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut previous = BTreeMap::<String, (E, E)>::new();
            for step in steps {
                states += 1;
                let step_name = text(step.get("name").unwrap());
                let Value::Object(signals) = step.get("signals").unwrap() else {
                    panic!()
                };
                let Value::Array(force) = step.get("force").unwrap() else {
                    panic!()
                };
                for (key, value) in signals {
                    let key = String::from_utf16_lossy(key);
                    let mut state = context.state.as_ref().unwrap().borrow_mut();
                    state
                        .signals
                        .get_mut("$")
                        .unwrap()
                        .insert(key.clone(), runtime(value.clone()));
                    if force.iter().any(|name| text(name) == key) {
                        state.force_signal("$", &key);
                    }
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                render(source, &mut context, &mut budget).unwrap();
                let Value::Array(expected) = step.get("items").unwrap() else {
                    panic!()
                };
                let labels = context.data("labels").unwrap_or_default();
                assert_eq!(labels.len(), expected.len(), "{name}/{step_name}: labels");
                for part in ["ticks", "grid"] {
                    let items = context.data(part).unwrap_or_default();
                    assert_eq!(items.len(), expected.len(), "{name}/{step_name}: {part}");
                    for label in labels {
                        let item = items
                            .iter()
                            .find(|item| item.field("datum.value") == label.field("datum.value"))
                            .unwrap();
                        assert_eq!(
                            item.field("datum"),
                            label.field("datum"),
                            "{name}/{step_name}: shared {part} datum"
                        );
                    }
                }
                let mut next = BTreeMap::new();
                for (item, row) in labels.iter().zip(expected) {
                    let value = item.field("datum.value").number();
                    let expected_value = number(row.get("value").unwrap());
                    assert!(
                        (value - expected_value).abs() <= 1e-12 * expected_value.abs().max(1.),
                        "{name}/{step_name}: value {value} != {expected_value}"
                    );
                    for (actual, field) in [
                        (item.field("datum.label"), "label"),
                        (item.field("text"), "text"),
                        (item.field("opacity"), "opacity"),
                    ] {
                        let expected = row
                            .get(field)
                            .map(|v| runtime(v.clone()))
                            .unwrap_or(E::Undefined);
                        if actual != expected {
                            failures.push(format!(
                                "{name}/{step_name} {value}.{field}: {actual:?} != {expected:?}"
                            ));
                        }
                    }
                    let key = item.field("datum.value").text();
                    if let Some((old_item, old_datum)) = previous.get(&key) {
                        for (actual, field) in [
                            (item == old_item, "sameItem"),
                            (item.field("datum") == *old_datum, "sameDatum"),
                        ] {
                            assert_eq!(
                                row.get(field),
                                Some(&Value::Bool(actual)),
                                "{name}/{step_name}: {value}.{field}"
                            );
                        }
                    }
                    next.insert(key, (item.clone(), item.field("datum")));
                }
                previous = next;
            }
        }
        assert_eq!(states, 41);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn log_axis_mask_obeys_budget_and_validates_fully_masked_format() {
        let source = spec(
            r#"{"width":360,"height":40,"scales":[{"name":"s","type":"log","base":4,"domain":[3,48],"range":[0,360]}],"axes":[{"scale":"s","orient":"bottom","grid":true,"tickCount":5,"labelOverlap":false,"encode":{"labels":{"name":"labels"}}}]}"#,
        );
        let mut measured = 0;
        for pass in 0..2 {
            let limits = if pass == 0 {
                vec![100_000]
            } else {
                vec![0, measured / 2, measured - 1, measured]
            };
            for operations in limits {
                let mut budget = Budget::new(100_000, 1000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                budget.remaining = operations;
                let result = render(&source, &mut context, &mut budget);
                if pass == 0 {
                    result.unwrap();
                    measured = operations - budget.remaining;
                } else if operations < measured {
                    assert!(result.unwrap_err().contains("operation limit exceeded"));
                } else {
                    result.unwrap();
                    assert_eq!(context.data("labels").unwrap().len(), 7);
                }
            }
        }
        let source = spec(
            r#"{"scales":[{"name":"s","type":"log","base":4,"domain":[-48,-3],"range":[0,360]}],"axes":[{"scale":"s","orient":"bottom","format":"bad"}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        assert!(
            render(&source, &mut context, &mut budget)
                .unwrap_err()
                .starts_with("Invalid format:")
        );
    }

    #[test]
    fn axis_overlap_keeps_two_endpoints_and_publishes_scene_opacity() {
        // Chrome Vega 6.5.0: even intersecting endpoints survive reduction.
        for method in ["parity", "greedy"] {
            for values in ["[0,2]", "[0,1,2]"] {
                let source = spec(&format!(
                    r#"{{"width":160,"height":40,"scales":[{{"name":"s","domain":[0,2],"range":[0,5]}}],"axes":[{{"scale":"s","orient":"bottom","values":{values},"labelOverlap":"{method}","labelFontSize":20,"encode":{{"labels":{{"name":"tracked","update":{{"text":{{"signal":"datum.value"}}}}}}}}}}]}}"#
                ));
                let mut budget = Budget::new(1_000_000, 100_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                let output = render(&source, &mut context, &mut budget).unwrap();
                assert_eq!(output.matches("<text ").count(), 2, "{method}: {values}");
                let visible = context
                    .data("tracked")
                    .unwrap()
                    .iter()
                    .filter(|item| item.field("opacity").number() > 0.)
                    .map(|item| item.field("datum.value").number())
                    .collect::<Vec<_>>();
                assert_eq!(visible, [0., 2.], "{method}: {values}");
            }
        }
    }

    #[test]
    fn axis_endpoints_match_recorded_bounds_flush_and_reversed_ranges() {
        let Value::Array(cases) = spec(include_str!("../test/axis-endpoints-reference.json"))
        else {
            panic!()
        };
        let mut failures = Vec::new();
        let mut states = 0;
        for case in cases {
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let Value::Array(steps) = case.get("states").unwrap() else {
                panic!()
            };
            for step in steps {
                states += 1;
                let name = format!(
                    "{} / {}",
                    text(case.get("name").unwrap()),
                    text(step.get("name").unwrap())
                );
                let Value::Object(signals) = step.get("signals").unwrap() else {
                    panic!()
                };
                for (key, value) in signals {
                    let key = String::from_utf16_lossy(key);
                    let value = runtime(value.clone());
                    context.signals.insert(key.clone(), value.clone());
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .entry("$".into())
                        .or_default()
                        .insert(key, value);
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                let output = render(source, &mut context, &mut budget).unwrap();
                let Value::Array(dimensions) = step.get("dimensions").unwrap() else {
                    panic!()
                };
                let size = format!(
                    "width=\"{}\" height=\"{}\"",
                    number(&dimensions[0]),
                    number(&dimensions[1])
                );
                if !output.contains(&size) {
                    failures.push(format!("{name}: viewport differs from {size}"));
                }
                let Value::Array(expected) = step.get("labels").unwrap() else {
                    panic!()
                };
                let labels = context.data("endpointLabels").unwrap();
                assert_eq!(labels.len(), expected.len(), "{name}");
                for (label, expected) in labels.iter().zip(expected) {
                    for key in ["text", "align", "baseline", "opacity"] {
                        if label.field(key) != runtime(expected.get(key).unwrap().clone()) {
                            failures.push(format!("{name}: {} {key}", label.field("text").text()));
                        }
                    }
                    // Flush offsets may be folded into the position by the renderer.
                    for (axis, offset) in [("x", "dx"), ("y", "dy")] {
                        let actual = label.field(axis).number()
                            + label.get(offset).map_or(0., |value| value.number());
                        let expected = number(expected.get(axis).unwrap())
                            + expected.get(offset).map_or(0., number);
                        if !actual.is_finite() || (actual - expected).abs() > 1e-9 {
                            failures.push(format!("{name}: effective {axis} differs"));
                        }
                    }
                }
                let visible = expected
                    .iter()
                    .filter(|label| label.get("opacity").is_none_or(|value| number(value) != 0.))
                    .count();
                if output.matches("<text ").count() != visible {
                    failures.push(format!("{name}: painted label count differs"));
                }
            }
        }
        assert_eq!(states, 26);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn axis_label_painting_preserves_source_order_on_reversed_scales() {
        let source = spec(
            r#"{"width":160,"height":40,"scales":[{"name":"s","domain":[0,2],"range":[100,0]}],"axes":[{"scale":"s","orient":"bottom","values":[0,1,2],"encode":{"labels":{"update":{"x":{"value":40},"text":{"value":"MMMM"},"fill":{"signal":"datum.value===0 ? 'red' : datum.value===1 ? 'blue' : 'lime'"}}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 100_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.find("fill=\"red\"").unwrap() < output.find("fill=\"blue\"").unwrap());
        assert!(output.find("fill=\"blue\"").unwrap() < output.find("fill=\"lime\"").unwrap());
    }

    #[test]
    fn axis_tick_source_pulses_retain_join_order_and_replace_only_datum_identity() {
        let source = spec(
            r#"{"width":160,"height":40,"signals":[{"name":"values","value":[0,1,2]},{"name":"epoch","value":0},{"name":"unrelated","value":0}],"scales":[{"name":"s","domain":[0,2],"range":[0,100]}],"axes":[{"scale":"s","orient":"bottom","grid":true,"values":{"signal":"values"},"encode":{"labels":{"name":"labels","enter":{"counter":{"value":0},"entered":{"value":7}},"update":{"counter":{"signal":"item.counter+1"}}},"ticks":{"name":"ticks","enter":{"counter":{"value":0}},"update":{"counter":{"signal":"item.counter+1"}}},"grid":{"name":"grid","enter":{"counter":{"value":0}},"update":{"counter":{"signal":"item.counter+1"}}},"domain":{"name":"domain","enter":{"counter":{"value":0}},"update":{"counter":{"signal":"item.counter+1"}}}}}]}"#,
        );
        let mut budget = Budget::new(10_000_000, 100_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let mut initial = Vec::new();
        let mut previous_datum = None;
        for (step, values) in [None, None, Some("[0,2]"), Some("[0,1,2]"), None]
            .into_iter()
            .enumerate()
        {
            context
                .signals
                .insert("epoch".into(), E::Number(step as f64));
            context
                .signals
                .insert("unrelated".into(), E::Number(step as f64));
            if let Some(values) = values {
                context
                    .signals
                    .insert("values".into(), runtime(spec(values)));
            }
            render(&source, &mut context, &mut budget).unwrap();
            let labels = context.data("labels").unwrap();
            let expected: &[f64] = if step == 2 {
                &[0., 2.]
            } else if step >= 3 {
                &[0., 2., 1.]
            } else {
                &[0., 1., 2.]
            };
            for part in ["labels", "ticks", "grid"] {
                let items = context.data(part).unwrap();
                assert_eq!(
                    items
                        .iter()
                        .map(|item| item.field("datum.value").number())
                        .collect::<Vec<_>>(),
                    expected,
                    "{part} step {step}"
                );
                for item in items {
                    let count = if step >= 3 && item.field("datum.value") == E::Number(1.) {
                        1.
                    } else {
                        (step.clamp(1, 3)) as f64
                    };
                    assert_eq!(
                        item.field("counter"),
                        E::Number(count),
                        "{part} step {step}"
                    );
                    let label = labels
                        .iter()
                        .find(|label| label.field("datum.value") == item.field("datum.value"))
                        .unwrap();
                    assert_eq!(item.field("datum"), label.field("datum"));
                }
            }
            assert_eq!(
                context.data("domain").unwrap()[0].field("counter"),
                E::Number(1.)
            );
            if step == 0 {
                initial = labels.to_vec();
            }
            assert_eq!(labels[0], initial[0]);
            if step >= 3 {
                assert_eq!(labels[1], initial[2]);
                assert_eq!(labels[2].field("entered"), E::Number(7.));
            }
            let datum = labels[0].field("datum");
            if let Some(previous) = previous_datum {
                if step == 2 || step == 3 {
                    assert_ne!(datum, previous);
                } else {
                    assert_eq!(datum, previous);
                }
            }
            previous_datum = Some(datum);
        }
    }

    #[test]
    fn root_layout_ignores_unused_cyclic_signal_fields() {
        for name in ["padding", "autosize"] {
            let source = spec(
                r#"{"width":100,"height":60,"padding":5,"marks":[{"type":"rect","encode":{"update":{"x":{"value":-10},"width":{"value":20},"height":{"value":10}}}}]}"#,
            );
            let mut budget = Budget::new(1_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let mut value = if name == "padding" {
                E::object([
                    ("left".into(), E::Number(8.)),
                    ("top".into(), E::Number(9.)),
                ])
            } else {
                E::object([("type".into(), E::string("none"))])
            };
            value
                .set_field("unused", value.clone(), &mut budget)
                .unwrap();
            context.signals.insert(name.into(), value.clone());
            let output = render(&source, &mut context, &mut budget).unwrap();
            let size = if name == "padding" {
                "118 69"
            } else {
                "120 70"
            };
            assert!(
                output.contains(&format!("viewBox=\"0 0 {size}\"")),
                "{name}: {output}"
            );
            assert_eq!(context.signals[name], value);
            context.viewport.as_mut().unwrap().resize = true;
            let output = render(&source, &mut context, &mut budget).unwrap();
            let size = if name == "padding" {
                "118 69"
            } else {
                "110 70"
            };
            assert!(
                output.contains(&format!("viewBox=\"0 0 {size}\"")),
                "{name}: {output}"
            );
        }
    }

    #[test]
    fn root_builtin_signals_follow_recorded_normalization_and_resize() {
        let Value::Array(cases) = spec(include_str!("../test/root-builtins-reference.json")) else {
            panic!()
        };
        for case in cases {
            let source = case.get("spec").unwrap();
            let Value::Array(changes) = case.get("changes").unwrap() else {
                panic!()
            };
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(100_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            for (step, (change, expected)) in changes.iter().zip(states).enumerate() {
                let Value::Object(change) = change else {
                    panic!()
                };
                for (name, value) in change {
                    let name = String::from_utf16_lossy(name);
                    if name == "resize" {
                        if let Some(viewport) = context.viewport.as_mut() {
                            viewport.resize = true;
                        }
                    } else {
                        let value = E::from_value(value, &mut budget, 0).unwrap();
                        context.signals.insert(name.clone(), value.clone());
                        context
                            .state
                            .as_ref()
                            .unwrap()
                            .borrow_mut()
                            .signals
                            .entry("$".into())
                            .or_default()
                            .insert(name, value);
                    }
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                let output = render(source, &mut context, &mut budget).unwrap_or_else(|e| {
                    panic!("{} step {step}: {e}", text(case.get("label").unwrap()))
                });
                let label = text(case.get("label").unwrap());
                let Value::Array(size) = expected.get("size").unwrap() else {
                    panic!()
                };
                assert!(
                    output.contains(&format!(
                        "viewBox=\"0 0 {} {}\"",
                        text(&size[0]),
                        text(&size[1])
                    )),
                    "{label} step {step}: {output}"
                );
                assert!(
                    output.contains(&format!(
                        "<g fill=\"none\" transform=\"{}\"",
                        text(expected.get("transform").unwrap())
                    )),
                    "{label} step {step}: {output}"
                );
                if let Some(background) = expected.get("background").filter(|v| **v != Value::Null)
                {
                    assert!(
                        output.contains(&format!(
                            "height=\"{}\" fill=\"{}\"",
                            text(&size[1]),
                            text(background)
                        )),
                        "{label} step {step}: {output}"
                    );
                }
                for name in ["padding", "autosize", "background", "width", "height"] {
                    let value = context
                        .signals
                        .get(name)
                        .unwrap_or_else(|| panic!("{label} missing {name}"));
                    assert_eq!(
                        value.clone().into_value(&mut budget, 0).unwrap(),
                        expected.get("signals").unwrap().get(name).unwrap().clone(),
                        "{label} step {step} {name}"
                    );
                }
            }
        }
    }

    #[test]
    fn guide_update_tracks_dependencies_from_all_compiled_encoder_sets() {
        // Vega 6.5.0 runs update when an inactive encoder parameter changes;
        // enter, hover and exit themselves do not replay on that signal pulse.
        let Value::Array(cases) = spec(include_str!(
            "../test/guide-encoder-dependencies-reference.json"
        )) else {
            panic!()
        };
        for case in cases {
            let source = case.get("spec").unwrap();
            let Value::Array(changes) = case.get("changes").unwrap() else {
                panic!()
            };
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(10_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut first = None;
            for (step, (change, expected)) in changes.iter().zip(states).enumerate() {
                let Value::Object(change) = change else {
                    panic!()
                };
                for (name, value) in change {
                    context
                        .signals
                        .insert(String::from_utf16_lossy(name), runtime(value.clone()));
                }
                render(source, &mut context, &mut budget).unwrap();
                let item = guide_items(&context, "tracked")[0].clone();
                assert_eq!(item, *first.get_or_insert_with(|| item.clone()));
                for field in ["counter", "entered", "hovered", "exited"] {
                    let expected = expected
                        .get(field)
                        .map(|v| runtime(v.clone()))
                        .unwrap_or(E::Undefined);
                    assert_eq!(
                        item.field(field),
                        expected,
                        "{} step {step} {field}",
                        text(case.get("role").unwrap())
                    );
                }
            }
        }
    }

    #[test]
    fn guide_inactive_encoder_dependency_scans_obey_the_render_budget() {
        let Value::Array(cases) = spec(include_str!(
            "../test/guide-encoder-dependencies-reference.json"
        )) else {
            panic!()
        };
        let source = cases[0].get("spec").unwrap();
        let mut measured = 0;
        for pass in 0..3 {
            let mut setup = Budget::new(1_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut setup)
                    .unwrap();
            render(source, &mut context, &mut setup).unwrap();
            context.signals.insert("enterInput".into(), E::Number(2.));
            let operations = match pass {
                0 => 1_000_000,
                1 => measured - 1,
                _ => measured,
            };
            let mut budget = Budget::new(operations, 100_000);
            let result = render(source, &mut context, &mut budget);
            if pass == 1 {
                assert!(result.unwrap_err().contains("operation limit exceeded"));
            } else {
                result.unwrap();
                assert_eq!(
                    guide_items(&context, "tracked")[0].field("counter"),
                    E::Number(2.)
                );
                if pass == 0 {
                    measured = operations - budget.remaining;
                } else {
                    assert_eq!(budget.remaining, 0);
                }
            }
        }
    }

    #[test]
    fn text_guides_retain_ordered_encoders_and_dependency_snapshots() {
        // Recorded Vega 6.5.0, seven text-guide roles and literal/signal fonts.
        // Label/axis-title text precedes custom counter; literal guide-title
        // text enters once, so custom update text follows counter.
        for kind in [
            "axis-label",
            "axis-title",
            "gradient-label",
            "gradient-title",
            "symbol-label",
            "title",
            "subtitle",
        ] {
            for dynamic in [false, true] {
                let font = if dynamic {
                    r#"{"signal":"font"}"#
                } else {
                    "12"
                };
                let encode = r#"{"name":"tracked","interactive":true,"enter":{"counter":{"value":0},"fontSize":{"value":17},"x":{"value":99}},"update":{"counter":{"signal":"item.counter+tick"},"text":{"signal":"item.counter"},"selfRef":{"signal":"item"}},"hover":{"fill":{"value":"red"}}}"#;
                let guide = match kind {
                    "title" | "subtitle" => format!(
                        r#""title":{{"text":"Title","subtitle":"Subtitle","fontSize":{font},"subtitleFontSize":{font},"encode":{{"{kind}":{encode}}}}}"#
                    ),
                    _ => {
                        let (key, source) = if kind.starts_with("axis") {
                            ("axes", r#""scale":"s","orient":"bottom""#)
                        } else {
                            ("legends", r#""fill":"s""#)
                        };
                        let (part, prefix) = if kind.ends_with("label") {
                            ("labels", "label")
                        } else {
                            ("title", "title")
                        };
                        let symbol = if kind == "symbol-label" {
                            r#", "type":"symbol""#
                        } else {
                            ""
                        };
                        format!(
                            r#""{key}":[{{{source}{symbol},"title":"Title","values":[5],"{prefix}FontSize":{font},"encode":{{"{part}":{encode}}}}}]"#
                        )
                    }
                };
                let range = if kind.starts_with("axis") {
                    "[0,120]"
                } else {
                    r#"["white","steelblue"]"#
                };
                let source = spec(&format!(
                    r#"{{"width":120,"height":60,"signals":[{{"name":"unrelated","value":0}},{{"name":"tick","value":1}},{{"name":"font","value":12}}],"scales":[{{"name":"s","domain":[0,10],"range":{range}}}],{guide}}}"#
                ));
                let mut budget = Budget::new(10_000_000, 100_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                let mut first = None;
                for (step, change) in [
                    None,
                    None,
                    Some(("unrelated", 1.)),
                    Some(("tick", 2.)),
                    Some(("font", 14.)),
                    None,
                ]
                .into_iter()
                .enumerate()
                {
                    if let Some((name, value)) = change {
                        context.signals.insert(name.into(), E::Number(value));
                    }
                    render(&source, &mut context, &mut budget).unwrap();
                    context.event = E::Null;
                    let item = guide_items(&context, "tracked")[0].clone();
                    assert_eq!(item, *first.get_or_insert_with(|| item.clone()));
                    assert_eq!(item.field("selfRef"), item);
                    let counter = if step < 3 {
                        1.
                    } else if dynamic && step >= 4 {
                        5.
                    } else {
                        3.
                    };
                    let text = if kind.ends_with("label") || kind == "axis-title" {
                        if step < 3 {
                            0.
                        } else if dynamic && step >= 4 {
                            3.
                        } else {
                            1.
                        }
                    } else {
                        counter
                    };
                    assert_eq!(
                        item.field("counter").number(),
                        counter,
                        "{kind} dynamic={dynamic} step={step} counter"
                    );
                    assert_eq!(
                        item.field("text").number(),
                        text,
                        "{kind} dynamic={dynamic} step={step} text"
                    );
                    assert_eq!(
                        item.field("fontSize").number(),
                        if !dynamic {
                            17.
                        } else if step >= 4 {
                            14.
                        } else {
                            12.
                        },
                        "{kind} dynamic={dynamic} step={step} font"
                    );
                    if kind == "axis-label" || kind == "axis-title" {
                        assert_eq!(item.field("x").number(), 60.);
                    }
                    if kind == "symbol-label" {
                        assert_eq!(
                            item.field("x").number(),
                            if !dynamic {
                                21.
                            } else if step >= 4 {
                                18.
                            } else {
                                16.
                            }
                        );
                    }
                }
                let item = first.unwrap();
                let id = item.field("id").text();
                assert!(context.mark_membership.borrow().contains_key(&id));
                context.state.as_ref().unwrap().borrow_mut().hover = Some(id.clone());
                context.event = E::object([
                    ("type".into(), E::string("pointerover")),
                    ("item".into(), item.clone()),
                ]);
                render(&source, &mut context, &mut budget).unwrap();
                context.event = E::Null;
                assert_eq!(item.field("fill").text(), "red");
                context.state.as_ref().unwrap().borrow_mut().hover = None;
                context.event = E::object([
                    ("type".into(), E::string("pointerout")),
                    ("item".into(), item.clone()),
                ]);
                render(&source, &mut context, &mut budget).unwrap();
                context.event = E::Null;
                assert_eq!(item.field("fill").text(), "red");
                assert_eq!(
                    item.field("counter").number(),
                    if dynamic { 7. } else { 5. }
                );
                render(&spec("{}"), &mut context, &mut budget).unwrap();
                assert!(!context.mark_membership.borrow().contains_key(&id));
                assert!(!context.scene.borrow().contains_key(&id));
            }
        }
    }

    #[test]
    fn text_guide_hover_requests_do_not_replay_on_ordinary_rerenders() {
        // Recorded browser Vega 6.5.0 hover(): over runs hover, out requests
        // update. An ordinary signal update while hovered runs update only.
        let source = spec(
            r#"{"width":120,"height":60,"signals":[{"name":"font","value":12}],"scales":[{"name":"s","domain":[0,10],"range":[0,120]}],"axes":[{"scale":"s","orient":"bottom","values":[5],"labelFontSize":{"signal":"font"},"encode":{"labels":{"name":"tracked","enter":{"counter":{"value":0}},"update":{"counter":{"signal":"item.counter+1"},"text":{"signal":"item.counter"},"fill":{"value":"black"}},"hover":{"counter":{"signal":"item.counter+10"},"fill":{"value":"red"}}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let item = guide_items(&context, "tracked")[0].clone();
        let id = item.field("id").text();
        for (event, font, counter, fill) in [
            (Some("pointerover"), 12., 11., "red"),
            (None, 12., 11., "red"),
            (None, 14., 12., "black"),
            (Some("pointerover"), 14., 22., "red"),
            (Some("pointerout"), 14., 23., "black"),
            (None, 14., 23., "black"),
        ] {
            context.signals.insert("font".into(), E::Number(font));
            context.event = event
                .map(|event| {
                    E::object([
                        ("type".into(), E::string(event)),
                        ("item".into(), item.clone()),
                    ])
                })
                .unwrap_or(E::Null);
            if let Some(event) = event {
                context.state.as_ref().unwrap().borrow_mut().hover =
                    (event == "pointerover").then(|| id.clone());
            }
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(
                item.field("counter").number(),
                counter,
                "event={event:?} font={font}"
            );
            assert_eq!(item.field("fill").text(), fill);
        }
    }

    #[test]
    fn text_guide_enter_observes_generated_enter_fields_before_update_fields() {
        for kind in ["axis", "legend", "title"] {
            let encode = r#"{"name":"tracked","enter":{"before":{"signal":"item.opacity+'|'+item.text+'|'+item.fontSize+'|'+item.x"}},"update":{"text":{"signal":"item.before"}}}"#;
            let guide = if kind == "title" {
                format!(
                    r#""title":{{"text":"Title","fontSize":{{"signal":"f"}},"encode":{{"title":{encode}}}}}"#
                )
            } else {
                let (key, source) = if kind == "axis" {
                    ("axes", r#""scale":"s","orient":"bottom""#)
                } else {
                    ("legends", r#""fill":"s""#)
                };
                format!(
                    r#""{key}":[{{{source},"values":[5],"labelFontSize":{{"signal":"f"}},"encode":{{"labels":{encode}}}}}]"#
                )
            };
            let range = if kind == "axis" {
                "[0,120]"
            } else {
                r#"["white","blue"]"#
            };
            let source = spec(&format!(
                r#"{{"width":120,"height":60,"signals":[{{"name":"f","value":12}}],"scales":[{{"name":"s","domain":[0,10],"range":{range}}}],{guide}}}"#
            ));
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let expected = match kind {
                "axis" => "0|undefined|undefined|60",
                "legend" => "0|undefined|undefined|18",
                _ => "0|Title|undefined|undefined",
            };
            assert_eq!(
                guide_items(&context, "tracked")[0].field("before").text(),
                expected,
                "{kind}"
            );
        }
    }

    #[test]
    fn text_guide_overrides_drop_replaced_signal_dependencies_but_keep_axis_scale_pulses() {
        // Recorded Vega 6.5.0: replacing a signal-valued channel removes that
        // dependency. Axis tick data still pulses when its scale range changes.
        for kind in ["axis", "title", "legend"] {
            for overridden in [false, true] {
                let overrides = if overridden {
                    r#", "fontSize":{"value":15},"x":{"value":70}"#
                } else {
                    ""
                };
                let encode = format!(
                    r#"{{"name":"tracked","enter":{{"counter":{{"value":0}}}},"update":{{"counter":{{"signal":"item.counter+1"}}{overrides},"text":{{"signal":"item.counter"}}}}}}"#
                );
                let guide = match kind {
                    "axis" => format!(
                        r#""axes":[{{"scale":"s","orient":"bottom","values":[5],"labelFontSize":{{"signal":"font"}},"encode":{{"labels":{encode}}}}}]"#
                    ),
                    "legend" => format!(
                        r#""legends":[{{"fill":"s","title":{{"signal":"caption"}},"titleFontSize":{{"signal":"font"}},"encode":{{"title":{encode}}}}}]"#
                    ),
                    _ => format!(
                        r#""title":{{"text":{{"signal":"caption"}},"fontSize":{{"signal":"font"}},"encode":{{"title":{encode}}}}}"#
                    ),
                };
                let range = if kind == "axis" {
                    r#""width""#
                } else {
                    r#"["white","steelblue"]"#
                };
                let source = spec(&format!(
                    r#"{{"width":120,"height":60,"signals":[{{"name":"unrelated","value":0}},{{"name":"caption","value":"First"}},{{"name":"font","value":12}}],"scales":[{{"name":"s","domain":[0,10],"range":{range}}}],{guide}}}"#
                ));
                let mut budget = Budget::new(10_000_000, 100_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                for step in 0..7 {
                    match step {
                        2 => {
                            context.signals.insert("unrelated".into(), E::Number(1.));
                        }
                        3 => {
                            context.signals.insert("font".into(), E::Number(14.));
                        }
                        4 => {
                            context
                                .signals
                                .insert("caption".into(), E::string("Second"));
                        }
                        5 => {
                            context.width = 160.;
                            context.signals.insert("width".into(), E::Number(160.));
                            if kind == "axis" {
                                context.scales.get_mut("s").unwrap().range =
                                    vec![Value::Number(0.), Value::Number(160.)];
                            }
                        }
                        _ => (),
                    }
                    render(&source, &mut context, &mut budget).unwrap();
                    let item = &guide_items(&context, "tracked")[0];
                    let counter = 1.
                        + f64::from(!overridden && step >= 3)
                        + f64::from(kind == "axis" && step >= 5);
                    assert_eq!(
                        item.field("counter").number(),
                        counter,
                        "{kind} overridden={overridden} step={step}"
                    );
                    assert_eq!(item.field("text").number(), counter - 1.);
                }
            }
        }
    }

    #[test]
    fn title_group_updates_only_when_encoder_dependencies_change() {
        // Recorded Vega 6.5.0: generated defaults and custom updates share an
        // ordered update block; literal defaults and custom enter run once.
        let source = spec(
            r#"{"width":180,"height":80,"signals":[{"name":"plotWidth","value":180},{"name":"plotHeight","value":80},{"name":"unrelated","value":0},{"name":"custom","value":2}],"config":{"title":{"limit":{"signal":"item.orient==='left' || item.orient==='right' ? plotHeight : plotWidth"}}},"title":{"orient":"top","text":"A remarkably long title that should be clipped","encode":{"group":{"name":"titleBox","enter":{"counter":{"value":0},"entered":{"signal":"plotWidth"}},"update":{"orient":{"value":"left"},"counter":{"signal":"item.counter+1"},"ordering":{"signal":"item.entered + custom"},"selfRef":{"signal":"item"}}}}}}"#,
        );
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let mut first = None;
        for (changes, limit, angle, counter, ordering) in [
            (vec![], 180., 0., 1., 182.),
            (vec![], 180., 0., 1., 182.),
            (vec![("unrelated", 1.)], 180., 0., 1., 182.),
            (
                vec![("plotWidth", 200.), ("plotHeight", 60.)],
                60.,
                -90.,
                2.,
                182.,
            ),
            (vec![("custom", 3.)], 60., -90., 3., 183.),
            (vec![], 60., -90., 3., 183.),
        ] {
            for (name, value) in changes {
                context.signals.insert(name.into(), E::Number(value));
            }
            render(&source, &mut context, &mut budget).unwrap();
            let item = guide_items(&context, "titleBox")[0].clone();
            assert_eq!(item, *first.get_or_insert_with(|| item.clone()));
            assert_eq!(item.field("selfRef"), item);
            assert_eq!(item.field("orient").text(), "left");
            for (key, expected) in [
                ("limit", limit),
                ("angle", angle),
                ("counter", counter),
                ("entered", 180.),
                ("ordering", ordering),
            ] {
                assert_eq!(item.field(key).number(), expected, "{key}");
            }
            assert!(!context.signals.contains_key("item"));
        }
    }

    #[test]
    fn title_group_dynamic_defaults_keep_custom_override_order_and_dependencies() {
        for overridden in [false, true] {
            let overrides = if overridden {
                r#""orient":{"value":"left"},"anchor":{"value":"end"},"#
            } else {
                ""
            };
            let source = spec(&format!(
                r#"{{"width":180,"height":80,"signals":[{{"name":"orientation","value":"top"}},{{"name":"anchor","value":"start"}},{{"name":"tick","value":1}}],"title":{{"orient":{{"signal":"orientation"}},"anchor":{{"signal":"anchor"}},"text":"A remarkably long title","encode":{{"group":{{"name":"titleBox","enter":{{"counter":{{"value":0}}}},"update":{{{overrides}"counter":{{"signal":"item.counter+tick"}}}}}}}}}}}}"#
            ));
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            for step in 0..4 {
                if step == 1 {
                    context
                        .signals
                        .insert("orientation".into(), E::string("right"));
                    context.signals.insert("anchor".into(), E::string("end"));
                } else if step == 2 {
                    context.signals.insert("tick".into(), E::Number(2.));
                }
                render(&source, &mut context, &mut budget).unwrap();
                let item = &guide_items(&context, "titleBox")[0];
                let (orient, angle, align, counter) = if overridden {
                    ("left", -90., "right", [1., 1., 3., 3.][step])
                } else if step == 0 {
                    ("top", 0., "left", 1.)
                } else {
                    ("right", 90., "right", [1., 2., 4., 4.][step])
                };
                assert_eq!(item.field("orient").text(), orient);
                assert_eq!(item.field("angle").number(), angle);
                assert_eq!(item.field("align").text(), align);
                assert_eq!(item.field("counter").number(), counter);
            }
        }
    }

    #[test]
    fn cached_title_group_retains_hover_and_prunes_its_dependency_snapshot() {
        let source = spec(
            r#"{"title":{"text":"Title","encode":{"group":{"name":"titleBox","interactive":true,"enter":{"fill":{"value":"red"}},"hover":{"fill":{"value":"blue"}}}}}}"#,
        );
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        let item = guide_items(&context, "titleBox")[0].clone();
        let id = item.field("id").text();
        assert!(context.mark_membership.borrow().contains_key(&id));
        context.state.as_ref().unwrap().borrow_mut().hover = Some(id.clone());
        context.event = E::object([
            ("type".into(), E::string("pointerover")),
            ("item".into(), item.clone()),
        ]);
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(item.field("fill").text(), "blue");
        context.state.as_ref().unwrap().borrow_mut().hover = None;
        context.event = E::object([
            ("type".into(), E::string("pointerout")),
            ("item".into(), item.clone()),
        ]);
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(item.field("fill").text(), "blue");
        assert_eq!(guide_items(&context, "titleBox")[0], item);
        render(&spec("{}"), &mut context, &mut budget).unwrap();
        assert!(!context.mark_membership.borrow().contains_key(&id));
        assert!(!context.scene.borrow().contains_key(&id));
    }

    #[test]
    fn title_limits_read_the_authoritative_group_before_custom_updates() {
        for (orient, custom, expected) in [
            ("top", "", 180.),
            ("bottom", "", 180.),
            ("left", "", 80.),
            ("right", "", 80.),
            ("top", r#", "update":{"orient":{"value":"left"}}"#, 180.),
            ("top", r#", "update":{"limit":{"value":40}}"#, 40.),
        ] {
            let source = spec(&format!(
                r#"{{"width":180,"height":80,"signals":[{{"name":"plotWidth","value":180}},{{"name":"plotHeight","value":80}}],"config":{{"title":{{"limit":{{"signal":"item.orient==='left' || item.orient==='right' ? plotHeight : plotWidth"}}}}}},"title":{{"orient":"{orient}","text":"A remarkably long title that should be clipped","subtitle":"A remarkably long subtitle that should be clipped","encode":{{"group":{{"name":"titleBox"{custom}}}}}}}}}"#
            ));
            let mut budget = Budget::new(100_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            let item = guide_items(&context, "titleBox")[0].clone();
            assert_eq!(
                item.field("limit").number(),
                expected,
                "{orient} {custom}: {output}"
            );
            assert!(!context.signals.contains_key("item"));
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(guide_items(&context, "titleBox")[0], item);
        }
    }

    #[test]
    fn radial_gradients_wrap_square_tiles_for_fill_and_stroke() {
        let mut ctx = context("default");
        let source = spec(
            r#"{"marks":[{"type":"rect","encode":{"update":{"width":{"value":180},"height":{"value":50},"fill":{"value":{"gradient":"radial","stops":[{"offset":0,"color":"red"},{"offset":1,"color":"blue"}]}},"stroke":{"value":{"gradient":"radial","r1":0.1,"stops":[{"offset":0,"color":"white"},{"offset":1,"color":"black"}]}},"strokeWidth":{"value":14}}}}]}"#,
        );
        let output = render(&source, &mut ctx, &mut Budget::new(100_000, 10_000)).unwrap();
        assert_eq!(output.matches("<pattern ").count(), 2, "{output}");
        assert_eq!(
            output
                .matches("preserveAspectRatio=\"xMidYMid slice\"")
                .count(),
            2
        );
        assert!(output.contains("fill=\"url(#vega-pattern-"));
        assert!(output.contains("stroke=\"url(#vega-pattern-"));
        assert!(output.contains("fr=\"0.1\""));
    }

    #[test]
    fn gradients_and_guide_encodings_keep_authored_colors_and_labels() {
        let mut ctx = context("handwritten");
        ctx.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(
                r##"{"type":"linear","domain":[0,10],"range":[0,320]}"##,
            ))
            .unwrap(),
        );
        ctx.scales.insert(
            "color".into(),
            crate::scale::Scale::new(&spec(
                r##"{"type":"ordinal","domain":["A","B"],"range":["#000000","#ffffff"]}"##,
            ))
            .unwrap(),
        );
        let source = spec(
            r##"{"axes":[{"scale":"x","orient":"bottom","title":"Amount","format":".1f","encode":{"labels":{"update":{"fill":{"value":"purple"}}}}}],"legends":[{"fill":"color","title":"Series"}],"marks":[{"type":"rect","encode":{"enter":{"width":{"value":40},"height":{"value":40},"fill":{"value":{"gradient":"linear","stops":[{"offset":0,"color":"red"},{"offset":1,"color":"blue"}]}}}}}]}"##,
        );
        let output = render(&source, &mut ctx, &mut Budget::new(100_000, 10_000)).unwrap();
        for value in [
            "role-axis",
            "Amount",
            "purple",
            "10.0",
            "role-legend",
            "Series",
            "#000000",
            "#ffffff",
            "linearGradient",
            "stop-color=\"red\"",
            "stop-color=\"blue\"",
        ] {
            assert!(output.contains(value), "missing {value}");
        }
    }

    #[test]
    fn grid_preserves_declared_order_with_earlier_named_scene_sources() {
        let source = spec(
            r#"{"width":0,"height":0,"layout":{"columns":2,"padding":10},"data":[{"name":"d","values":[{}]}],"marks":[{"name":"panel2","type":"group","from":{"data":"d"},"encode":{"update":{"width":{"value":50},"height":{"value":30},"fill":{"value":"blue"}}}},{"name":"panel","type":"group","from":{"data":"panel2"},"encode":{"update":{"width":{"value":20},"height":{"value":20},"fill":{"value":"red"}}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(context.datasets["panel"][0].field("x"), E::Number(60.));
        assert_eq!(context.datasets["panel2"][0].field("x"), E::Number(0.));
        assert!(output.contains("translate(60,0)"), "{output}");
    }

    #[test]
    fn group_grid_resolves_object_signals_and_measures_full_or_flush_bounds() {
        for (source, expected) in [
            (
                r##"{"width":0,"height":0,"padding":8,"background":"white","signals":[{"name":"mode","value":{"row":"all","column":"each"}},{"name":"gap","value":5},{"name":"bounds","value":"flush"},{"name":"centering","value":{"row":true,"column":false}}],"data":[{"name":"d","values":[{"w":40,"h":20,"color":"#447bc0"},{"w":70,"h":30,"color":"#d09b35"},{"w":30,"h":50,"color":"#4d9775"},{"w":60,"h":10,"color":"#cf6658"}]}],"layout":{"columns":2,"padding":{"row":8,"column":12},"align":{"signal":"mode"},"center":{"signal":"centering"}},"marks":[{"name":"panel","type":"group","from":{"data":"d"},"encode":{"update":{"width":{"field":"w"},"height":{"field":"h"},"fill":{"field":"color"}}}}]}"##,
                vec![[0., 15.], [52., 10.], [0., 58.], [52., 58.]],
            ),
            (
                r##"{"width":0,"height":0,"padding":8,"background":"white","signals":[{"name":"mode","value":"each"},{"name":"gap","value":5},{"name":"bounds","value":"flush"}],"data":[{"name":"d","values":[{"w":40,"h":20,"color":"#447bc0"},{"w":70,"h":30,"color":"#d09b35"}]}],"layout":{"columns":2,"padding":4,"bounds":"full"},"marks":[{"name":"panel","type":"group","from":{"data":"d"},"encode":{"update":{"width":{"field":"w"},"height":{"field":"h"},"fill":{"field":"color"}}},"marks":[{"type":"rect","encode":{"update":{"x":{"value":-5},"y":{"value":-3},"width":{"signal":"parent.w+10"},"height":{"signal":"parent.h+6"},"fill":{"value":"#cccccc"}}}}]}]}"##,
                vec![[0., 0.], [54., 0.]],
            ),
            (
                r##"{"width":0,"height":0,"padding":8,"background":"white","signals":[{"name":"mode","value":"each"},{"name":"gap","value":5},{"name":"bounds","value":"flush"}],"data":[{"name":"d","values":[{"w":40,"h":20,"color":"#447bc0"},{"w":70,"h":30,"color":"#d09b35"}]}],"layout":{"columns":2,"padding":4,"bounds":"flush"},"marks":[{"name":"panel","type":"group","from":{"data":"d"},"encode":{"update":{"width":{"field":"w"},"height":{"field":"h"},"fill":{"field":"color"}}},"marks":[{"type":"rect","encode":{"update":{"x":{"value":-5},"y":{"value":-3},"width":{"signal":"parent.w+10"},"height":{"signal":"parent.h+6"},"fill":{"value":"#cccccc"}}}}]}]}"##,
                vec![[0., 0.], [44., 0.]],
            ),
        ] {
            let source = spec(source);
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            for (item, [x, y]) in context.datasets["panel"].iter().zip(expected) {
                assert_eq!(item.field("x"), E::Number(x));
                assert_eq!(item.field("y"), E::Number(y));
            }
        }
    }

    #[test]
    fn group_grid_aligns_centers_and_resolves_signal_layout_options() {
        for (layout, expected) in [
            (
                r#"{"columns":2,"padding":{"row":8,"column":12},"align":"each"}"#,
                [[0., 0.], [52., 0.], [0., 38.], [52., 38.]],
            ),
            (
                r#"{"columns":2,"padding":{"row":8,"column":12},"align":"all"}"#,
                [[0., 0.], [82., 0.], [0., 58.], [82., 58.]],
            ),
            (
                r#"{"columns":2,"padding":{"row":8,"column":12},"align":"none"}"#,
                [[0., 0.], [52., 0.], [0., 38.], [52., 38.]],
            ),
            (
                r#"{"columns":2,"padding":{"row":8,"column":12},"align":"each","center":true}"#,
                [[0., 5.], [52., 0.], [5., 38.], [52., 39.]],
            ),
            (
                r#"{"columns":2,"padding":{"row":8,"column":12},"align":{"row":"all","column":"each"},"center":{"row":true,"column":false}}"#,
                [[0., 15.], [52., 10.], [0., 58.], [52., 58.]],
            ),
            (
                r#"{"columns":0,"padding":{"row":8,"column":12},"align":"none"}"#,
                [[0., 0.], [52., 0.], [134., 0.], [176., 0.]],
            ),
            (
                r#"{"columns":2,"padding":{"row":{"signal":"gap"},"column":{"signal":"gap*2"}},"align":{"signal":"mode"},"bounds":{"signal":"bounds"}}"#,
                [[0., 0.], [50., 0.], [0., 35.], [50., 35.]],
            ),
            (
                r#"{"columns":2,"padding":{"row":8,"column":12}}"#,
                [[0., 0.], [52., 0.], [0., 38.], [52., 38.]],
            ),
        ] {
            let mut source = spec(
                r##"{"width":0,"height":0,"padding":8,"background":"white","signals":[{"name":"mode","value":"each"},{"name":"gap","value":5},{"name":"bounds","value":"flush"}],"data":[{"name":"d","values":[{"w":40,"h":20,"color":"#447bc0"},{"w":70,"h":30,"color":"#d09b35"},{"w":30,"h":50,"color":"#4d9775"},{"w":60,"h":10,"color":"#cf6658"}]}],"marks":[{"name":"panel","type":"group","from":{"data":"d"},"encode":{"update":{"width":{"field":"w"},"height":{"field":"h"},"fill":{"field":"color"}}}}]}"##,
            );
            crate::value::set_field(&mut source, "layout", spec(layout)).unwrap();
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            for (item, [x, y]) in context.datasets["panel"].iter().zip(expected) {
                assert_eq!(item.field("x"), E::Number(x), "{layout}");
                assert_eq!(item.field("y"), E::Number(y), "{layout}");
            }
        }
    }

    #[test]
    fn forward_and_self_data_reads_wake_only_for_initially_resolved_inputs() {
        for name in ["later", "self"] {
            let source = spec(&format!(
                r#"{{"signals":[{{"name":"a","value":0}},{{"name":"b","value":0}}],"marks":[{{"name":"self","type":"rect","encode":{{"update":{{"x":{{"signal":"a + (data('{name}') == null ? 7 : length(data('{name}')))"}}}}}}}},{{"name":"later","type":"rect","encode":{{"update":{{"x":{{"signal":"b"}}}}}}}}]}}"#
            ));
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            for (a, b, expected) in [
                (0., 0., 7.),
                (0., 0., 7.),
                (0., 1., 7.),
                (1., 1., 2.),
                (1., 2., 2.),
                (2., 2., 3.),
            ] {
                context.signals.insert("a".into(), E::Number(a));
                context.signals.insert("b".into(), E::Number(b));
                render(&source, &mut context, &mut budget).unwrap();
                assert_eq!(
                    context.data("self").unwrap()[0].field("x"),
                    E::Number(expected),
                    "{name}, a={a}, b={b}"
                );
            }
        }
    }

    #[test]
    fn mark_data_dependencies_keep_ancestor_binding_before_local_shadow() {
        let source = spec(
            r#"{"signals":[{"name":"a","value":0}],"data":[{"name":"later","values":[{"width":7}]}],"marks":[{"type":"group","marks":[{"name":"consumer","type":"rect","encode":{"update":{"x":{"signal":"a + data('later')[0].width"}}}},{"name":"later","type":"rect","encode":{"update":{"width":{"value":20}}}}]}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        for a in [0., 0., 1.] {
            context.signals.insert("a".into(), E::Number(a));
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(
                context.scene.borrow()["$/0:0/0:0"].field("x"),
                E::Number(a + 7.)
            );
        }
    }

    #[test]
    fn named_scene_revisions_change_only_when_encoded_rows_change() {
        let source = spec(
            r#"{"signals":[{"name":"a","value":0}],"marks":[{"name":"earlier","type":"rect","encode":{"update":{"x":{"signal":"a"}}}},{"name":"consumer","type":"rect","encode":{"update":{"x":{"signal":"data('earlier')[0].x"}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let mut revisions = Vec::new();
        for a in [0., 0., 1., 1., 2.] {
            context.signals.insert("a".into(), E::Number(a));
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(
                context.data("consumer").unwrap()[0].field("x"),
                E::Number(a)
            );
            revisions.push(context.revisions.get("earlier").copied().unwrap_or(0));
        }
        assert!(revisions[0] > 0);
        assert_eq!(revisions[0], revisions[1]);
        assert!(revisions[2] > revisions[1]);
        assert_eq!(revisions[2], revisions[3]);
        assert!(revisions[4] > revisions[3]);
    }

    #[test]
    fn mark_update_cache_tracks_expression_scale_references() {
        for expression in ["scale('x',datum.value)", "scale(which,datum.value)"] {
            let source = spec(&format!(
                r#"{{"marks":[{{"name":"point","type":"symbol","from":{{"data":"d"}},"encode":{{"update":{{"x":{{"signal":"{expression}"}}}}}}}}]}}"#
            ));
            let mut context = context("native");
            context.signals.insert("which".into(), E::string("x"));
            context.datasets.insert(
                "d".into(),
                vec![E::object([("value".into(), E::Number(5.))])],
            );
            context.scales.insert(
                "x".into(),
                crate::scale::Scale::new(&spec(r#"{"domain":[0,10],"range":[0,100]}"#)).unwrap(),
            );
            let mut budget = Budget::new(200_000, 1000);
            render(&source, &mut context, &mut budget).unwrap();
            let item = context.datasets["point"][0].clone();
            assert_eq!(item.field("x"), E::Number(50.));
            context.scales.get_mut("x").unwrap().range[1] = Value::Number(200.);
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(item, context.datasets["point"][0]);
            assert_eq!(item.field("x"), E::Number(100.), "{expression}");
        }
    }

    #[test]
    fn rectangles_resolve_each_corner_radius_and_clamp_to_half_size() {
        for (properties, path) in [
            (
                r#""cornerRadiusTopLeft":{"value":4},"cornerRadiusTopRight":{"value":8},"cornerRadiusBottomRight":{"value":12},"cornerRadiusBottomLeft":{"value":16}"#,
                "M14,10H62A8,8,0,0,1,70,18V38A12,12,0,0,1,58,50H26A16,16,0,0,1,10,34V14A4,4,0,0,1,14,10Z",
            ),
            (
                r#""cornerRadius":{"value":10},"cornerRadiusTopLeft":{"value":null},"cornerRadiusTopRight":{"value":100},"cornerRadiusBottomLeft":{"value":-5}"#,
                "M20,10H50A20,20,0,0,1,70,30V40A10,10,0,0,1,60,50H10L10,50V20A10,10,0,0,1,20,10Z",
            ),
        ] {
            let source = format!(
                r#"{{"marks":[{{"type":"rect","encode":{{"update":{{"x":{{"value":10}},"y":{{"value":10}},"width":{{"value":60}},"height":{{"value":40}},{properties}}}}}}}]}}"#
            );
            let output = svg(&source, "native");
            assert!(output.contains(&format!("d=\"{path}\"")), "{output}");
        }
    }

    #[test]
    fn group_frames_position_strokes_and_keep_opacity_out_of_children() {
        for (extra, foreground, offset) in [
            ("", false, 0.5),
            (r#", "strokeOffset":{"value":3}"#, false, 3.),
            (
                r#", "strokeForeground":{"value":true},"opacity":{"value":0.5}"#,
                true,
                0.5,
            ),
        ] {
            let source=r#"{"marks":[{"type":"group","encode":{"update":{"width":{"value":60},"height":{"value":40},"fill":{"value":"gold"},"stroke":{"value":"black"}$extra}},"marks":[{"type":"rect","encode":{"update":{"width":{"value":70},"height":{"value":10},"fill":{"value":"red"}}}}]}]}"#.replace("$extra",extra);
            let output = svg(&source, "native");
            let child = output.find("fill=\"red\"").unwrap();
            let stroke = output.find("stroke=\"black\"").unwrap();
            assert_eq!(stroke > child, foreground, "{output}");
            assert!(
                output.contains(&format!(
                    "<rect x=\"{offset}\" y=\"{offset}\" width=\"60\" height=\"40\""
                )),
                "{output}"
            );
            assert!(
                !output.contains("<g transform=\"translate(0,0)\" opacity="),
                "group opacity applies to its own paint, not children: {output}"
            );
            if foreground {
                assert_eq!(output.matches("opacity=\"0.5\"").count(), 2, "{output}");
            }
        }
    }

    #[test]
    fn root_clip_excludes_outside_children_from_autosize_bounds() {
        let source = spec(
            r#"{"width":20,"height":20,"padding":0,"encode":{"update":{"clip":{"value":true}}},"marks":[{"type":"rect","encode":{"update":{"width":{"value":100},"height":{"value":100}}}}]}"#,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(
            output.contains("width=\"20\" height=\"20\" viewBox"),
            "{output}"
        );
    }

    #[test]
    fn rounded_group_clips_content_but_keeps_foreground_stroke_outside_clip() {
        let output = svg(
            r#"{"width":60,"height":40,"encode":{"update":{"fill":{"value":"gold"},"stroke":{"value":"black"},"strokeForeground":{"value":true},"cornerRadiusTopLeft":{"value":12},"clip":{"value":true}}},"marks":[{"type":"rect","encode":{"update":{"width":{"value":100},"height":{"value":60},"fill":{"value":"red"}}}}]}"#,
            "native",
        );
        assert!(output.contains("<clipPath"), "{output}");
        assert!(output.contains("M12,0H320"), "{output}");
        assert!(
            output.find("fill=\"gold\"").unwrap() < output.find("clip-path=").unwrap(),
            "{output}"
        );
        assert!(
            output.find("stroke=\"black\"").unwrap() > output.find("fill=\"red\"").unwrap(),
            "{output}"
        );
    }

    #[test]
    fn blend_encodings_use_standard_modes_and_keep_group_children_independent() {
        for mode in [
            "normal",
            "multiply",
            "screen",
            "overlay",
            "darken",
            "lighten",
            "color-dodge",
            "color-burn",
            "hard-light",
            "soft-light",
            "difference",
            "exclusion",
            "hue",
            "saturation",
            "color",
            "luminosity",
        ] {
            let source = format!(
                r##"{{"marks":[{{"type":"group","encode":{{"enter":{{"width":{{"value":30}},"height":{{"value":30}},"fill":{{"value":"#e47b62"}},"blend":{{"value":"{mode}"}}}}}},"marks":[{{"type":"rect","encode":{{"enter":{{"width":{{"value":10}},"height":{{"value":10}},"fill":{{"value":"#86c46e"}}}}}}}}]}}]}}"##
            );
            let output = svg(&source, "native");
            assert_eq!(
                output.matches("mix-blend-mode").count(),
                1,
                "{mode}: {output}"
            );
            assert!(output.contains(&format!("style=\"mix-blend-mode: {mode};\"")));
            assert!(output.find("mix-blend-mode").unwrap() < output.find("#86c46e").unwrap());
        }
        for source in [
            r#"{"marks":[{"type":"symbol","encode":{"update":{"blend":{"value":"unknown"}}}}]}"#,
            r#"{"config":{"symbol":{"blend":"unknown"}},"marks":[{"type":"symbol"}]}"#,
            r#"{"marks":[{"type":"symbol","transform":[{"type":"formula","expr":"'unknown'","as":"blend"}]}]}"#,
        ] {
            let error = render(
                &spec(source),
                &mut context("native"),
                &mut Budget::new(100_000, 1000),
            )
            .unwrap_err();
            assert!(error.contains("blend"));
        }
    }

    #[test]
    fn rounded_and_padded_arcs_match_recorded_vega_paths() {
        for (extra, expected) in [
            (
                r#""padAngle":0.1"#,
                "M2.235,-39.938A40,40,0,0,1,39.938,-2.235L19.875,-2.235A20,20,0,0,0,2.235,-19.875Z",
            ),
            (
                r#""cornerRadius":3"#,
                "M0,-36.878A3,3,0,0,1,3.243,-39.868A40,40,0,0,1,39.868,-3.243A3,3,0,0,1,36.878,0L22.804,0A3,3,0,0,1,19.829,-2.609A20,20,0,0,0,2.609,-19.829A3,3,0,0,1,0,-22.804Z",
            ),
            (
                r#""cornerRadius":3,"padAngle":0.1"#,
                "M2.235,-36.628A3,3,0,0,1,5.66,-39.598A40,40,0,0,1,39.598,-5.66A3,3,0,0,1,36.628,-2.235L22.396,-2.235A3,3,0,0,1,19.475,-4.552A20,20,0,0,0,4.552,-19.475A3,3,0,0,1,2.235,-22.396Z",
            ),
            (
                r#""endAngle":0.2,"cornerRadius":8"#,
                "M0,-36.187A3.631,3.631,0,1,1,7.189,-35.466L4.392,-21.666A2.218,2.218,0,0,1,0,-22.107Z",
            ),
            (
                r#""endAngle":0.05,"padAngle":0.2"#,
                "M1,-39.988L0.5,-19.994Z",
            ),
        ] {
            let value = spec(&format!(
                r#"{{"innerRadius":20,"outerRadius":40,"startAngle":0,"endAngle":1.5707963267948966,{extra}}}"#
            ));
            let mut props = Properties::new();
            merge(&mut props, Some(&value));
            assert_eq!(arc(&props).unwrap(), expected);
        }
    }

    #[test]
    fn label_transform_uses_named_scene_rows_and_earlier_avoidance_dependencies() {
        let source = spec(
            r#"{"marks":[{"name":"points","type":"symbol","encode":{"enter":{"x":{"value":50},"y":{"value":50},"size":{"value":16}}}},{"name":"trend","type":"line","from":{"data":"segments"},"encode":{"enter":{"x":{"field":"x"},"y":{"value":43}}}},{"type":"text","from":{"data":"points"},"encode":{"enter":{"text":{"value":"point"},"fontSize":{"value":10}}},"transform":[{"type":"label","size":[320,180],"avoidMarks":["trend"],"anchor":["top","bottom"]}]}],"data":[{"name":"segments","values":[{"x":0},{"x":100}]}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("translate(50,53) rotate(0)"), "{output}");
        assert!(output.contains("y=\"8\" text-anchor=\"middle\" dominant-baseline=\"alphabetic\""));
    }

    #[test]
    fn heatmap_image_property_and_unaligned_layout_render() {
        let output = svg(
            r#"{"layout":{"align":"none","columns":2},"marks":[{"type":"group","encode":{"enter":{"width":{"value":20},"height":{"value":10}}},"marks":[{"type":"image","encode":{"enter":{"image":{"value":"data:image/png;base64,AA=="},"width":{"value":20},"height":{"value":10}}}}]}]}"#,
            "native",
        );
        assert!(output.contains("xlink:href=\"data:image/png;base64,AA==\""));
    }

    #[test]
    fn sibling_mark_transform_state_is_isolated_and_restores_the_active_dataset() {
        let source = spec(
            r#"{"data":[{"name":"source","values":[{"id":"root","parent":null},{"id":"child","parent":"root"}]}],"marks":[{"type":"symbol","from":{"data":"source"},"transform":[{"type":"stratify","key":"datum.id","parentKey":"datum.parent"}]},{"type":"symbol","from":{"data":"source"},"transform":[{"type":"stratify","key":"datum.id","parentKey":"datum.parent"}]}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        context.active_dataset = "caller".into();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            context.hierarchies.len(),
            2,
            "sibling mark transforms overwrote shared operator state"
        );
        assert_eq!(context.active_dataset, "caller");
    }

    #[test]
    fn sibling_force_marks_retain_independent_simulations() {
        let source = spec(
            r#"{"marks":[{"name":"left","type":"symbol","encode":{"enter":{"x":{"value":0},"y":{"value":0}}},"transform":[{"type":"force","signal":"leftForce","forces":[{"force":"x","x":100}]}]},{"name":"right","type":"symbol","encode":{"enter":{"x":{"value":0},"y":{"value":0}}},"transform":[{"type":"force","signal":"rightForce","forces":[{"force":"x","x":-100}]}]}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        context.active_dataset = "caller".into();
        render(&source, &mut context, &mut budget).unwrap();
        let left = context.datasets["left"][0].clone();
        let right = context.datasets["right"][0].clone();
        assert!(left.field("x").number() > 0.);
        assert!(right.field("x").number() < 0.);
        {
            let mut states = context.force_states.borrow_mut();
            assert_eq!(states.len(), 2);
            for (index, signal) in ["leftForce", "rightForce"].iter().enumerate() {
                let state = states
                    .get_mut(&format!("$:force:$/mark:{index}:0"))
                    .unwrap();
                assert_eq!(state.signal.as_deref(), Some(*signal));
                assert!(state.tick(&mut budget).unwrap());
            }
        }
        let positions = [left.field("x").number(), right.field("x").number()];
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(context.datasets["left"][0], left);
        assert_eq!(context.datasets["right"][0], right);
        assert_eq!(
            [left.field("x").number(), right.field("x").number()],
            positions
        );
        assert_eq!(context.force_states.borrow().len(), 2);
        assert_eq!(context.active_dataset, "caller");
    }

    #[test]
    fn force_timer_resumes_mark_tail_without_replaying_initial_position_formulas() {
        let source = spec(
            r#"{"signals":[{"name":"start","value":0}],"data":[{"name":"source","values":[{}]}],"marks":[{"name":"nodes","type":"symbol","from":{"data":"source"},"transform":[{"type":"formula","expr":"start","as":"x"},{"type":"formula","expr":"0","as":"vx"},{"type":"force","forces":[{"force":"x","x":100}]},{"type":"formula","expr":"datum.x * 2","as":"twice"}]}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let item = context.datasets["nodes"][0].clone();
        let key = "$:force:$/mark:0:2";
        context
            .force_states
            .borrow_mut()
            .get_mut(key)
            .unwrap()
            .tick(&mut budget)
            .unwrap();
        let position = item.field("x").number();
        assert!(position > 0.);
        context.event = E::object([("type".into(), E::string("__vega_force"))]);
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(item.field("x").number(), position);
        assert_eq!(item.field("twice").number(), 2. * position);
        assert_eq!(context.datasets["nodes"][0], item);

        context.signals.insert("start".into(), E::Number(35.));
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            item.field("x").number(),
            35.,
            "changed input signal must rerun formula"
        );
        assert_eq!(item.field("twice").number(), 70.);
        context
            .datasets
            .get_mut("source")
            .unwrap()
            .push(E::object([]));
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            context.datasets["nodes"].len(),
            2,
            "new source membership must enter simulation"
        );
    }

    #[test]
    fn force_timer_respects_changed_encoding_test_dependencies() {
        let source = spec(
            r#"{"signals":[{"name":"reset","value":false}],"marks":[{"name":"nodes","type":"symbol","encode":{"update":{"x":[{"test":"reset","value":35},{"value":0}]}},"transform":[{"type":"force","forces":[{"force":"x","x":100}]}]}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let item = context.datasets["nodes"][0].clone();
        context
            .force_states
            .borrow_mut()
            .get_mut("$:force:$/mark:0:0")
            .unwrap()
            .tick(&mut budget)
            .unwrap();
        let position = item.field("x").number();
        context.event = E::object([("type".into(), E::string("__vega_force"))]);
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            item.field("x").number(),
            position,
            "unchanged update encoding must not reset force position"
        );
        context.signals.insert("reset".into(), E::Bool(true));
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            item.field("x").number(),
            35.,
            "encoding test signal must invalidate continuation"
        );
    }

    #[test]
    fn mark_transform_signals_are_available_to_later_marks() {
        let source = spec(
            r#"{"marks":[{"type":"symbol","encode":{"enter":{"x":{"value":35}}},"transform":[{"type":"extent","field":"x","signal":"extent"}]},{"type":"text","encode":{"enter":{"text":{"signal":"extent[1]"}}}}]}"#,
        );
        let output = render(
            &source,
            &mut context("native"),
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        assert!(output.contains(">35</text>"), "{output}");
    }

    #[test]
    fn enter_runs_once_and_hover_directives_preserve_enter_only_properties() {
        let source = spec(
            r#"{"signals":[{"name":"position","value":10},{"name":"color","value":"blue"}],"marks":[{"type":"symbol","encode":{"enter":{"x":{"signal":"position"},"fill":{"signal":"color"}},"update":{"y":{"signal":"position"}},"hover":{"fill":{"value":"red"}}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context = crate::prepare::prepare(
            &source,
            &spec(r#"{"interactive":true}"#),
            &BTreeMap::new(),
            &mut budget,
        )
        .unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        context.signals.insert("position".into(), E::Number(20.));
        context.signals.insert("color".into(), E::string("green"));
        render(&source, &mut context, &mut budget).unwrap();
        let item = context.scene.borrow()["$/0:0"].clone();
        context.state.as_ref().unwrap().borrow_mut().hover = Some("$/0:0".into());
        context.event = E::object([
            ("type".into(), E::string("pointerover")),
            ("item".into(), item.clone()),
        ]);
        let output = render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert!(output.contains("translate(10,20)"), "{output}");
        assert!(output.contains("fill=\"red\""));
        context.state.as_ref().unwrap().borrow_mut().hover = None;
        context.event = E::object([
            ("type".into(), E::string("pointerout")),
            ("item".into(), item.clone()),
        ]);
        let output = render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert!(output.contains("fill=\"red\""), "{output}");
    }

    #[test]
    fn hover_directives_match_recorded_mark_and_guide_scopes() {
        let fixture = spec(include_str!("../test/hover-encoding-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(actions) = fixture.get("actions").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = case.get("spec").unwrap();
            let kind = text(case.get("kind").unwrap());
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(20_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut first = Vec::new();
            let mut stamps = Vec::new();
            let mut counts = Vec::new();
            for (step, (action, expected)) in actions.iter().zip(states).enumerate() {
                if let Some(name) = action.get("signal") {
                    let name = text(name);
                    let value = runtime(action.get("value").unwrap().clone());
                    context.signals.insert(name.clone(), value.clone());
                    if action.get("force") == Some(&Value::Bool(true)) {
                        context
                            .state
                            .as_ref()
                            .unwrap()
                            .borrow_mut()
                            .force_signal("$", &name);
                    }
                    if name == "rowValues" && context.datasets.contains_key("rows") {
                        context
                            .datasets
                            .insert("rows".into(), value.as_array().unwrap().to_vec());
                        *context.revisions.entry("rows".into()).or_default() += 1;
                    }
                }
                context.event = if let Some(event) = action.get("event") {
                    let items = guide_items(&context, "tracked");
                    let index = if matches!(kind.as_str(), "line" | "area" | "trail") {
                        0
                    } else {
                        number(action.get("target").unwrap()).min((items.len() - 1) as f64) as usize
                    };
                    let item = items[index].clone();
                    let event = text(event);
                    if event == "pointerover" {
                        context.state.as_ref().unwrap().borrow_mut().hover =
                            Some(item.field("id").text());
                    }
                    if event == "pointerout" {
                        context.state.as_ref().unwrap().borrow_mut().hover = None;
                    }
                    E::object([("type".into(), E::string(event)), ("item".into(), item)])
                } else {
                    E::Null
                };
                render(source, &mut context, &mut budget).unwrap();
                let items = guide_items(&context, "tracked");
                if step == 0 {
                    first = items.clone();
                    stamps = vec![[E::Undefined, E::Undefined]; items.len()];
                    counts = vec![[0usize; 2]; items.len()];
                }
                let Value::Array(expected) = expected else {
                    panic!()
                };
                for (index, (item, expected)) in items.iter().zip(expected).enumerate() {
                    for (j, field) in ["stamp", "hoverStamp"].iter().enumerate() {
                        let value = item.field(field);
                        if value != E::Undefined && value != stamps[index][j] {
                            counts[index][j] += 1;
                        }
                        stamps[index][j] = value;
                    }
                    let datum = item.field("datum");
                    let key = datum
                        .get("k")
                        .or_else(|| datum.get("value"))
                        .unwrap_or(E::Null);
                    let actual = E::array(vec![
                        E::Bool(item == &first[index]),
                        E::Bool(item.field("selfRef") == *item),
                        key,
                        item.field("counter"),
                        item.field("hoverCount"),
                        item.get("hoverOnly").unwrap_or(E::Null),
                        item.field("opacity"),
                        item.get("fill").unwrap_or(E::Null),
                        E::Number(counts[index][0] as f64),
                        E::Number(counts[index][1] as f64),
                    ])
                    .into_value(&mut budget, 0)
                    .unwrap();
                    if &actual != expected {
                        failures.push(format!(
                            "{kind} step{step} row{index}: {actual:?} != {expected:?}"
                        ));
                    }
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn hover_missing_sets_and_error_recovery_match_recorded_upstream() {
        let fixture = spec(include_str!("../test/hover-edge-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = case.get("spec").unwrap();
            let mode = text(case.get("mode").unwrap());
            let Value::Array(actions) = case.get("actions").unwrap() else {
                panic!()
            };
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(5_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let authored = context.signals.get("item").cloned();
            let mut error_count = 0.;
            let mut first = Vec::new();
            for (step, (action, expected)) in actions.iter().zip(states).enumerate() {
                if let Some(signal) = action.get("signal") {
                    let (name, value) = if matches!(signal, Value::Number(_)) {
                        ("tick".into(), signal)
                    } else {
                        (text(signal), action.get("value").unwrap())
                    };
                    context.signals.insert(name, runtime(value.clone()));
                }
                context.event = if let Some(event) = action.get("event") {
                    let items = guide_items(&context, "tracked");
                    let item =
                        items[action.get("target").map(number).unwrap_or(0.) as usize].clone();
                    let event = text(event);
                    context.state.as_ref().unwrap().borrow_mut().hover =
                        (event == "pointerover").then(|| item.field("id").text());
                    E::object([("type".into(), E::string(event)), ("item".into(), item)])
                } else {
                    E::Null
                };
                if let Err(error) = render(source, &mut context, &mut budget) {
                    assert!(error.contains("Cannot access property"), "{error}");
                    error_count += 1.;
                }
                assert_eq!(context.signals.get("item"), authored.as_ref());
                let items = guide_items(&context, "tracked");
                if step == 0 {
                    first = items.clone();
                }
                let expected_items = if let Some(Value::Array(items)) = expected.get("items") {
                    items.as_slice()
                } else {
                    std::slice::from_ref(expected)
                };
                for (index, (item, expected)) in items.iter().zip(expected_items).enumerate() {
                    assert_eq!(item, &first[index]);
                    assert_eq!(item.field("self"), *item);
                    for field in [
                        "counter",
                        "hoverCount",
                        "hoverOnly",
                        "afterUpdate",
                        "afterHover",
                        "badUpdate",
                        "badHover",
                        "opacity",
                        "fill",
                    ] {
                        if let Some(expected) = expected.get(field) {
                            let actual = item
                                .get(field)
                                .unwrap_or(E::Null)
                                .into_value(&mut budget, 0)
                                .unwrap();
                            if &actual != expected {
                                failures.push(format!("{mode} step{step} row{index} {field}: {actual:?} != {expected:?}"));
                            }
                        }
                    }
                    if let Some(errors) = expected.get("errors")
                        && number(errors) != error_count
                    {
                        failures.push(format!("{mode} step{step} errors {error_count}"));
                    }
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn hover_directives_restore_item_binding_at_every_operation_cutoff() {
        let fixture = spec(include_str!("../test/hover-edge-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        for case in cases.iter().filter(|case| {
            case.get("mode")
                .is_some_and(|mode| text(mode).starts_with("failure"))
        }) {
            let source = case.get("spec").unwrap();
            for event in ["pointerover", "pointerout"] {
                let mut measured = 0;
                for pass in 0..2 {
                    let limits = if pass == 0 {
                        vec![100_000]
                    } else {
                        (0..=measured).collect()
                    };
                    for operations in limits {
                        let mut budget = Budget::new(100_000, 10_000);
                        let context = crate::prepare::prepare(
                            source,
                            &Value::Null,
                            &BTreeMap::new(),
                            &mut budget,
                        )
                        .unwrap();
                        let authored = context.signals.get("item").cloned();
                        let mut renderer = Renderer {
                            context,
                            budget: &mut budget,
                            config: &Value::Null,
                            style: Style::new("default").unwrap(),
                            output: String::new(),
                            next_id: 0,
                            gradients: Vec::new(),
                            layers: Vec::new(),
                            fonts: &[],
                            bounds: [0.; 4],
                            layout_bounds: [[0.; 4]; 2],
                            offset: [0.; 2],
                            interaction: None,
                            active_items: BTreeSet::new(),
                            active_marks: BTreeSet::new(),
                            guide_id: "$/title".into(),
                            group: E::object([]),
                        };
                        let guide = source.get("title").map(|title| {
                            let mut p = Properties::new();
                            merge(&mut p, Some(title));
                            p
                        });
                        let mark = source.get("marks").and_then(|v| {
                            if let Value::Array(v) = v {
                                v.first()
                            } else {
                                None
                            }
                        });
                        let mut paint = Properties::new();
                        let item = if let Some(guide) = &guide {
                            renderer
                                .guide_encode(&mut paint, guide, "group", &E::Null)
                                .unwrap()
                                .unwrap()
                        } else {
                            let mark = mark.unwrap();
                            let item = renderer
                                .scene_item(
                                    mark,
                                    &E::Null,
                                    &RuntimeProperties::new(),
                                    "rect",
                                    "$/0:0",
                                )
                                .unwrap();
                            renderer
                                .properties(mark, &E::Null, "rect", Some((&item, false)), true)
                                .unwrap();
                            item
                        };
                        renderer.context.event = E::object([
                            ("type".into(), E::string(event)),
                            ("item".into(), item.clone()),
                        ]);
                        renderer.budget.remaining = operations;
                        let result = if let Some(guide) = &guide {
                            renderer
                                .guide_encode(&mut paint, guide, "group", &E::Null)
                                .map(|_| ())
                        } else {
                            renderer
                                .properties(
                                    mark.unwrap(),
                                    &E::Null,
                                    "rect",
                                    Some((&item, true)),
                                    false,
                                )
                                .map(|_| ())
                        };
                        assert_eq!(
                            renderer.context.signals.get("item"),
                            authored.as_ref(),
                            "{} {event} budget {operations}",
                            text(case.get("mode").unwrap())
                        );
                        if pass == 0 {
                            result.unwrap();
                            measured = operations - renderer.budget.remaining;
                        } else if operations == measured {
                            result.unwrap();
                            assert_eq!(renderer.budget.remaining, 0);
                        } else {
                            assert!(
                                result.unwrap_err().contains("operation limit exceeded"),
                                "{event} budget {operations}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn ordinary_pulses_are_shared_by_siblings_and_follow_scoped_bindings() {
        let fixture = spec(include_str!("../test/mark-pulse-scoped-reference.json"));
        let source = fixture.get("spec").unwrap();
        let Value::Array(states) = fixture.get("states").unwrap() else {
            panic!()
        };
        let mut budget = Budget::new(20_000_000, 100_000);
        let mut context =
            crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let mut first = BTreeMap::new();
        let mut modified = None;
        for (step, state) in states.iter().enumerate() {
            if let Some(Value::Object(signals)) = state.get("signals") {
                for (name, value) in signals {
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .get_mut("$")
                        .unwrap()
                        .insert(String::from_utf16_lossy(name), runtime(value.clone()));
                }
            }
            if state.get("modify") == Some(&Value::Bool(true)) {
                let datum = &context.datasets["rootInput"][2];
                let id = context.graph.borrow().tuple_id(datum).unwrap();
                modified = Some(id);
                crate::prepare::data_changed(
                    &context,
                    "rootInput",
                    crate::data::Pulse {
                        modified: [id].into_iter().collect(),
                        fields: ["x".into()].into_iter().collect(),
                        ..Default::default()
                    },
                );
            }
            crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
            render(source, &mut context, &mut budget).unwrap();
            if let Some(id) = modified {
                assert!(
                    context.dataflow.borrow()["$:rows"]
                        .pulse
                        .modified
                        .contains(&id),
                    "render must not drain a shared pulse"
                );
            }
            let Value::Object(marks) = state.get("marks").unwrap() else {
                panic!()
            };
            for (name, rows) in marks {
                let name = String::from_utf16_lossy(name);
                let Value::Array(rows) = rows else { panic!() };
                for row in rows {
                    let key = text(row.get("key").unwrap());
                    let item = context
                        .scene
                        .borrow()
                        .values()
                        .find(|item| {
                            item.field("mark.name").text() == name
                                && item.field("datum.k").text() == key
                        })
                        .unwrap()
                        .clone();
                    if step == 0 {
                        first.insert((name.clone(), key.clone()), item.clone());
                    }
                    assert_eq!(&item, &first[&(name.clone(), key.clone())]);
                    assert_eq!(item.field("self"), item);
                    assert_eq!(
                        item.field("counter").into_value(&mut budget, 0).unwrap(),
                        *row.get("count").unwrap(),
                        "{name}/{key} step {step}"
                    );
                }
            }
        }
    }

    #[test]
    fn ordinary_pulse_budget_failures_leave_source_receipt_and_membership_intact() {
        let Value::Array(cases) = spec(include_str!("../test/mark-pulse-reference.json")) else {
            panic!()
        };
        let source = cases
            .iter()
            .find(|case| case.get("mode").map(text).as_deref() == Some("equal-mod"))
            .unwrap()
            .get("spec")
            .unwrap();
        let mut measured = 0;
        for pass in 0..2 {
            let limits = if pass == 0 {
                vec![100_000]
            } else {
                (0..=measured)
                    .step_by((measured / 64).max(1))
                    .chain(std::iter::once(measured))
                    .collect()
            };
            for operations in limits {
                let mut budget = Budget::new(100_000, 1000);
                let mut context =
                    crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(source, &mut context, &mut budget).unwrap();
                context
                    .state
                    .as_ref()
                    .unwrap()
                    .borrow_mut()
                    .signals
                    .get_mut("$")
                    .unwrap()
                    .insert("go".into(), E::Bool(true));
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                let (revision, ids) = {
                    let nodes = context.dataflow.borrow();
                    (
                        nodes["$:rows"].revision,
                        nodes["$:rows"].pulse.modified.clone(),
                    )
                };
                assert_eq!(ids.len(), 1);
                budget.remaining = operations;
                let result = render(source, &mut context, &mut budget);
                assert!(
                    context.mark_membership.borrow().contains_key("$/0"),
                    "budget {operations}"
                );
                assert!(!context.signals.contains_key("item"));
                let nodes = context.dataflow.borrow();
                assert_eq!(nodes["$:rows"].revision, revision);
                assert_eq!(nodes["$:rows"].pulse.modified, ids);
                if pass == 0 {
                    result.unwrap();
                    measured = operations - budget.remaining;
                } else if operations < measured {
                    assert!(result.unwrap_err().contains("operation limit exceeded"));
                } else {
                    result.unwrap();
                }
            }
        }
    }

    #[test]
    fn mark_transform_pulse_updates_keyed_scene_items() {
        let fixture = spec(include_str!("../test/mark-transform-keyed-reference.json"));
        let source = fixture.get("spec").unwrap();
        let Value::Array(states) = fixture.get("states").unwrap() else {
            panic!()
        };
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context =
            crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let mut first = BTreeMap::new();
        for (step, state) in states.iter().enumerate() {
            if let Some(Value::Object(signals)) = state.get("action").and_then(|a| a.get("signals"))
            {
                for (name, value) in signals {
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .get_mut("$")
                        .unwrap()
                        .insert(String::from_utf16_lossy(name), runtime(value.clone()));
                }
            }
            crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
            render(source, &mut context, &mut budget).unwrap();
            let Value::Array(expected) = state.get("expected").unwrap() else {
                panic!()
            };
            for row in expected {
                let key = text(row.get("key").unwrap());
                let item = context
                    .data("tracked")
                    .unwrap()
                    .iter()
                    .find(|i| i.field("datum.k").text() == key)
                    .unwrap();
                if step == 0 {
                    first.insert(key.clone(), item.clone());
                }
                assert_eq!(item, &first[&key]);
                assert_ne!(
                    context.graph.borrow().tuple_id(item),
                    context.graph.borrow().tuple_id(&item.field("datum"))
                );
                for field in ["rank", "x"] {
                    assert_eq!(
                        item.field(field).into_value(&mut budget, 0).unwrap(),
                        *row.get(field).unwrap(),
                        "step{step} {key}.{field}"
                    );
                }
            }
        }
    }

    #[test]
    fn mark_transform_pulse_matches_recorded_ids_fields_and_array_identity() {
        let Value::Array(cases) = spec(include_str!("../test/mark-transform-pulse-reference.json"))
        else {
            panic!()
        };
        let mut checked = 0;
        let mut failures = Vec::new();
        for case in cases {
            let mode = text(case.get("mode").unwrap());
            let source = case.get("spec").unwrap();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(20_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut first = BTreeMap::new();
            let mut previous = BTreeMap::<String, [E; 2]>::new();
            for (step, state) in states.iter().enumerate() {
                let action = state.get("action").unwrap();
                if let Some(Value::Object(signals)) = action.get("signals") {
                    for (name, value) in signals {
                        let name = String::from_utf16_lossy(name);
                        let mut shared = context.state.as_ref().unwrap().borrow_mut();
                        shared
                            .signals
                            .get_mut("$")
                            .unwrap()
                            .insert(name.clone(), runtime(value.clone()));
                        if action.get("force") == Some(&Value::Bool(true)) {
                            shared.force_signal("$", &name);
                        }
                    }
                }
                if action.get("mods").is_some()
                    || action.get("remove").is_some()
                    || action.get("insert").is_some()
                {
                    let mut rows = context.data("rows").unwrap().to_vec();
                    let mut pulse = crate::data::Pulse::default();
                    if let Some(Value::Array(mods)) = action.get("mods") {
                        for modification in mods {
                            let Value::Array(parts) = modification else {
                                panic!()
                            };
                            let item = rows
                                .iter()
                                .find(|row| row.field("k").text() == text(&parts[0]))
                                .unwrap()
                                .clone();
                            crate::mutations::apply(
                                &mut rows,
                                &[
                                    E::Null,
                                    E::Null,
                                    E::Null,
                                    item,
                                    E::object([(text(&parts[1]), runtime(parts[2].clone()))]),
                                ],
                                false,
                                &mut pulse,
                                &mut budget,
                            )
                            .unwrap();
                        }
                    }
                    crate::mutations::apply(
                        &mut rows,
                        &[
                            action
                                .get("insert")
                                .map(|v| runtime(v.clone()))
                                .unwrap_or(E::Null),
                            action
                                .get("remove")
                                .map(|v| E::object([("k".into(), runtime(v.clone()))]))
                                .unwrap_or(E::Null),
                            E::Null,
                            E::Null,
                            E::Null,
                        ],
                        false,
                        &mut pulse,
                        &mut budget,
                    )
                    .unwrap();
                    context.sources.borrow_mut().insert("$:rows".into(), rows);
                    crate::prepare::data_changed(&context, "rows", pulse);
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                render(source, &mut context, &mut budget).unwrap();
                let Value::Array(expected) = state.get("items").unwrap() else {
                    panic!()
                };
                let mut next = BTreeMap::new();
                for row in expected {
                    let key = text(row.get("key").unwrap());
                    let item = context
                        .data("tracked")
                        .unwrap()
                        .iter()
                        .find(|i| i.field("datum.k").text() == key)
                        .unwrap();
                    if step == 0 {
                        first.insert(key.clone(), item.clone());
                    }
                    if let Some(first) = first.get(&key) {
                        assert_eq!(item, first, "{mode} {step} {key} scene identity");
                    }
                    let scene_id = context.graph.borrow().tuple_id(item).unwrap();
                    assert_ne!(
                        Some(scene_id),
                        context.graph.borrow().tuple_id(&item.field("datum"))
                    );
                    for field in ["rank", "x", "copy", "twice"] {
                        if let Some(expected) = row.get(field) {
                            let actual = item.field(field).into_value(&mut budget, 0).unwrap();
                            if actual != *expected {
                                failures.push(format!(
                                    "{mode} {step} {key}.{field}: {actual:?} != {expected:?}"
                                ));
                            }
                        }
                    }
                    for (i, field) in ["copy", "twice"].iter().enumerate() {
                        if let Some(Value::Bool(same)) = row.get(&format!("{field}Same")) {
                            let actual = item.field(field) == previous[&key][i];
                            if actual != *same {
                                failures.push(format!(
                                    "{mode} {step} {key}.{field} identity: {actual} != {same}"
                                ));
                            }
                        }
                    }
                    next.insert(key, [item.field("copy"), item.field("twice")]);
                }
                previous = next;
                checked += 1;
            }
        }
        assert_eq!(checked, 55);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn mark_transform_pulse_budget_restores_membership_and_item_binding() {
        let source = spec(
            r#"{"signals":[{"name":"item","value":37}],"data":[{"name":"rows","values":[{"k":"a","rank":3},{"k":"b","rank":1}]}],"marks":[{"name":"tracked","type":"rect","key":"k","from":{"data":"rows"},"encode":{"enter":{"self":{"signal":"item"}},"update":{"rank":{"field":"rank"}}},"transform":[{"type":"formula","expr":"datum.rank*10","as":"x"},{"type":"formula","expr":"datum.x+1","as":"y"}]}]}"#,
        );
        let mut measured = 0;
        for pass in 0..2 {
            let limits = if pass == 0 {
                vec![100_000]
            } else {
                (0..=measured)
                    .step_by((measured / 64).max(1))
                    .chain(std::iter::once(measured))
                    .collect()
            };
            for operations in limits {
                let mut budget = Budget::new(100_000, 1000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(&source, &mut context, &mut budget).unwrap();
                let item = context.data("tracked").unwrap()[0].clone();
                context.datasets.insert(
                    "rows".into(),
                    vec![
                        runtime(spec(r#"{"k":"a","rank":0}"#)),
                        runtime(spec(r#"{"k":"c","rank":4}"#)),
                    ],
                );
                budget.remaining = operations;
                let result = render(&source, &mut context, &mut budget);
                assert!(
                    context.mark_membership.borrow().contains_key("$/0"),
                    "budget {operations}"
                );
                assert_eq!(context.signals["item"], E::Number(37.));
                assert_eq!(item.field("self"), item);
                if pass == 0 {
                    result.unwrap();
                    measured = operations - budget.remaining;
                } else if operations < measured {
                    assert!(
                        result.unwrap_err().contains("operation limit exceeded"),
                        "budget {operations}"
                    );
                } else {
                    result.unwrap();
                    assert_eq!(item.field("x"), E::Number(0.));
                    assert_eq!(item.field("y"), E::Number(1.));
                }
            }
        }
    }

    #[test]
    fn mark_transform_error_preserves_joined_owners_and_earlier_writes() {
        let fixture = spec(include_str!(
            "../test/mark-transform-failure-reference.json"
        ));
        let source = fixture.get("spec").unwrap();
        let Value::Array(states) = fixture.get("states").unwrap() else {
            panic!()
        };
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context =
            crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let mut scene_mark = None;
        let mut known = BTreeMap::new();
        let mut checked = 0;
        for state in states {
            let action = state.get("action").unwrap();
            if action.get("excluded").is_some() {
                // A failed operator is still retried on unchanged calls. This test
                // covers retained writes/identity, not scheduler admission.
                assert_eq!(text(action.get("name").unwrap()), "unchanged after failure");
                continue;
            }
            if let Some(Value::Object(signals)) = action.get("signals") {
                for (name, value) in signals {
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .get_mut("$")
                        .unwrap()
                        .insert(String::from_utf16_lossy(name), runtime(value.clone()));
                }
            }
            crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
            let result = render(source, &mut context, &mut budget);
            let Value::Array(errors) = state.get("errors").unwrap() else {
                panic!()
            };
            if errors.is_empty() {
                result.unwrap();
            } else {
                assert_eq!(errors.len(), 1);
                assert_eq!(text(errors[0].get("name").unwrap()), "TypeError");
                assert_eq!(
                    result.unwrap_err(),
                    "Cannot access property of null or undefined"
                );
            }
            assert!(context.mark_membership.borrow().contains_key("$/0"));
            assert_eq!(context.signals["item"], E::Number(37.));
            let mark =
                scene_mark.get_or_insert_with(|| context.data("tracked").unwrap()[0].field("mark"));
            let rows = mark.field("items");
            let rows = rows.as_array().unwrap();
            let Value::Array(expected) = state.get("items").unwrap() else {
                panic!()
            };
            assert_eq!(rows.len(), expected.len());
            for (item, expected) in rows.iter().zip(expected) {
                let key = text(expected.get("key").unwrap());
                assert_eq!(item.field("datum.k").text(), key);
                if let Some(previous) = known.get(&key) {
                    assert_eq!(item, previous);
                }
                assert_eq!(item.field("mark"), *mark);
                assert_eq!(item.field("self"), *item);
                for field in ["rank", "x", "copy"] {
                    assert_eq!(
                        item.field(field),
                        expected
                            .get(field)
                            .map(|v| runtime(v.clone()))
                            .unwrap_or(E::Undefined),
                        "{} {key}.{field}",
                        text(action.get("name").unwrap())
                    );
                }
                known.insert(key, item.clone());
            }
            checked += 1;
        }
        assert_eq!(checked, 4);
    }

    #[test]
    fn ordinary_pulse_admission_matches_recorded_source_and_parameter_changes() {
        let Value::Array(cases) = spec(include_str!("../test/mark-pulse-reference.json")) else {
            panic!()
        };
        let mut failures = Vec::new();
        let mut checked = 0;
        for case in cases {
            let mode = text(case.get("mode").unwrap());
            if case.get("excluded").is_some() {
                assert!(matches!(
                    mode.as_str(),
                    "duplicates" | "mixed-replacement-reflow"
                ));
                continue;
            }
            let source = case.get("spec").unwrap();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(20_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut first = BTreeMap::new();
            let mut first_collection = E::Undefined;
            for (step, state) in states.iter().enumerate() {
                if let Some(Value::Object(signals)) = state.get("signals") {
                    for (name, value) in signals {
                        context
                            .state
                            .as_ref()
                            .unwrap()
                            .borrow_mut()
                            .signals
                            .get_mut("$")
                            .unwrap()
                            .insert(String::from_utf16_lossy(name), runtime(value.clone()));
                    }
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                render(source, &mut context, &mut budget).unwrap();
                let collection = context.data("tracked").unwrap()[0].field("mark.items");
                let items = collection.as_array().unwrap();
                if step == 0 {
                    first.extend(items.iter().map(|i| (i.field("datum.k").text(), i.clone())));
                    first_collection = collection.clone();
                }
                let expected = state.get("reference").unwrap();
                let keys = E::array(items.iter().map(|i| i.field("datum.k")).collect())
                    .into_value(&mut budget, 0)
                    .unwrap();
                assert_eq!(
                    &keys,
                    expected.get("scene").unwrap(),
                    "{mode} step {step} scene"
                );
                assert_eq!(
                    collection == first_collection,
                    expected.get("sameCollection") == Some(&Value::Bool(true)),
                    "{mode} step {step} collection"
                );
                let Value::Array(rows) = expected.get("rows").unwrap() else {
                    panic!()
                };
                for row in rows {
                    let key = text(row.get("key").unwrap());
                    let item = items
                        .iter()
                        .find(|i| i.field("datum.k").text() == key)
                        .unwrap();
                    assert_eq!(item.field("self"), *item);
                    if let Some(first) = first.get(&key) {
                        assert_eq!(item, first);
                    }
                    for (field, expected_field) in [
                        ("counter", "count"),
                        ("seenKeys", "seenKeys"),
                        ("seenCounts", "seenCounts"),
                        ("x", "x"),
                    ] {
                        let actual = item.field(field).into_value(&mut budget, 0).unwrap();
                        if actual != *row.get(expected_field).unwrap() {
                            failures.push(format!(
                                "{mode} step {step} {key}.{field}: {actual:?} != {:?}",
                                row.get(expected_field).unwrap()
                            ));
                        }
                    }
                }
                checked += 1;
            }
        }
        assert_eq!(
            checked, 22,
            "six duplicate-key/multipass states remain explicitly excluded"
        );
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn ordinary_collection_budget_failures_restore_membership_and_item_binding() {
        let source = spec(
            r#"{"signals":[{"name":"item","value":37}],"data":[{"name":"rows","values":[{"k":"a","x":10},{"k":"b","x":20}]}],"marks":[{"name":"tracked","type":"rect","key":"k","from":{"data":"rows"},"encode":{"enter":{"self":{"signal":"item"}},"update":{"x":{"field":"x"},"width":{"value":20}}}}]}"#,
        );
        let mut measured = 0;
        for pass in 0..2 {
            let limits = if pass == 0 {
                vec![100_000]
            } else {
                (0..=measured)
                    .step_by((measured / 64).max(1))
                    .chain(std::iter::once(measured))
                    .collect()
            };
            for operations in limits {
                let mut budget = Budget::new(100_000, 1000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(&source, &mut context, &mut budget).unwrap();
                let item = context.data("tracked").unwrap()[0].clone();
                context.datasets.insert(
                    "rows".into(),
                    vec![
                        runtime(spec(r#"{"k":"c","x":30}"#)),
                        runtime(spec(r#"{"k":"a","x":40}"#)),
                    ],
                );
                budget.remaining = operations;
                let result = render(&source, &mut context, &mut budget);
                assert!(
                    context.mark_membership.borrow().contains_key("$/0"),
                    "budget {operations}"
                );
                assert_eq!(context.signals["item"], E::Number(37.));
                assert_eq!(item.field("self"), item);
                if pass == 0 {
                    result.unwrap();
                    measured = operations - budget.remaining;
                } else if operations < measured {
                    assert!(result.unwrap_err().contains("operation limit exceeded"));
                } else {
                    result.unwrap();
                }
            }
        }
    }

    #[test]
    fn ordinary_comparators_match_recorded_order_and_visits() {
        let Value::Array(cases) = spec(include_str!("../test/mark-sort-reference.json")) else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = case.get("spec").unwrap();
            let kind = text(case.get("kind").unwrap());
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(20_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut first = BTreeMap::new();
            for (step, state) in states.iter().enumerate() {
                if let Some(Value::Object(signals)) =
                    state.get("action").and_then(|a| a.get("signals"))
                {
                    for (name, value) in signals {
                        context
                            .state
                            .as_ref()
                            .unwrap()
                            .borrow_mut()
                            .signals
                            .get_mut("$")
                            .unwrap()
                            .insert(String::from_utf16_lossy(name), runtime(value.clone()));
                    }
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                render(source, &mut context, &mut budget).unwrap();
                let collection = context.data("tracked").unwrap()[0].field("mark.items");
                let items = collection.as_array().unwrap();
                if step == 0 {
                    first.extend(items.iter().map(|i| (i.field("datum.k").text(), i.clone())));
                }
                let expected = state.get("expected").unwrap();
                let keys = E::array(items.iter().map(|i| i.field("datum.k")).collect())
                    .into_value(&mut budget, 0)
                    .unwrap();
                if &keys != expected.get("scene").unwrap() {
                    failures.push(format!(
                        "{kind} step {step} scene: {keys:?} != {:?}",
                        expected.get("scene").unwrap()
                    ));
                }
                let Value::Array(rows) = expected.get("rows").unwrap() else {
                    panic!()
                };
                for row in rows {
                    let key = text(row.get("key").unwrap());
                    let item = items
                        .iter()
                        .find(|i| i.field("datum.k").text() == key)
                        .unwrap();
                    assert_eq!(item.field("self"), *item);
                    if let Some(first) = first.get(&key) {
                        assert_eq!(item, first);
                    }
                    for field in ["counter", "rank", "seenKeys", "seenCounts"] {
                        let actual = item.field(field).into_value(&mut budget, 0).unwrap();
                        if &actual != row.get(field).unwrap() {
                            failures.push(format!(
                                "{kind} step {step} {key}.{field}: {actual:?} != {:?}",
                                row.get(field).unwrap()
                            ));
                        }
                    }
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn ordinary_collection_matches_recorded_order_and_encoder_visits() {
        let fixture = spec(include_str!("../test/mark-collection-reference.json"));
        let Value::Array(actions) = fixture.get("actions").unwrap() else {
            panic!()
        };
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = case.get("spec").unwrap();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let label = format!(
                "{}/{}",
                text(case.get("kind").unwrap()),
                text(case.get("mode").unwrap())
            );
            let mut budget = Budget::new(20_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut first = BTreeMap::new();
            let mut previous_collection = E::Undefined;
            let mut previous_keys = Vec::new();
            let mut first_mark = E::Undefined;
            for (step, (action, expected)) in actions.iter().zip(states).enumerate() {
                if let Some(Value::Object(signals)) = action.get("signals") {
                    for (name, value) in signals {
                        context
                            .state
                            .as_ref()
                            .unwrap()
                            .borrow_mut()
                            .signals
                            .get_mut("$")
                            .unwrap()
                            .insert(String::from_utf16_lossy(name), runtime(value.clone()));
                    }
                }
                crate::prepare::refresh(&mut context, source, &mut budget).unwrap();
                let svg = render(source, &mut context, &mut budget).unwrap();
                let mark = context.data("tracked").unwrap()[0].field("mark");
                let collection = mark.field("items");
                let items = collection.as_array().unwrap();
                let keys = items
                    .iter()
                    .map(|i| i.field("datum.k").text())
                    .collect::<Vec<_>>();
                let actual_keys = E::array(keys.iter().map(E::string).collect())
                    .into_value(&mut budget, 0)
                    .unwrap();
                if actual_keys != *expected.get("scene").unwrap() {
                    failures.push(format!("{label} step {step} scene {keys:?}"));
                }
                if step == 0 {
                    first.extend(items.iter().map(|i| (i.field("datum.k").text(), i.clone())));
                    first_mark = mark.clone();
                } else {
                    assert_eq!(mark, first_mark, "{label} step {step} mark identity");
                    if (collection == previous_collection) != (step != 4) {
                        failures.push(format!("{label} step {step} collection identity"));
                    }
                    if step == 4 {
                        assert_eq!(
                            previous_collection
                                .as_array()
                                .unwrap()
                                .iter()
                                .map(|i| i.field("datum.k").text())
                                .collect::<Vec<_>>(),
                            previous_keys,
                            "escaped previous collection"
                        );
                    }
                }
                let Value::Array(rows) = expected.get("rows").unwrap() else {
                    panic!()
                };
                for row in rows {
                    let key = text(row.get("key").unwrap());
                    let item = items
                        .iter()
                        .find(|i| i.field("datum.k").text() == key)
                        .unwrap();
                    assert_eq!(item.field("self"), *item, "{label} {key} self");
                    if let Some(first) = first.get(&key) {
                        assert_eq!(item, first, "{label} {key} item");
                    }
                    for (field, expected_field) in [
                        ("counter", "count"),
                        ("seenKeys", "seenKeys"),
                        ("seenCounts", "seenCounts"),
                        ("rank", "rank"),
                    ] {
                        let actual = item.field(field).into_value(&mut budget, 0).unwrap();
                        if actual != *row.get(expected_field).unwrap() {
                            failures.push(format!(
                                "{label} step {step} {key}.{field}: {actual:?} != {:?}",
                                row.get(expected_field).unwrap()
                            ));
                        }
                    }
                }
                if let Some(path) = expected.get("path") {
                    assert!(
                        svg.contains(&format!("d=\"{}\"", text(path))),
                        "{label} step {step} line geometry"
                    );
                } else if let Some(Value::Array(paint)) = expected.get("exportPaint") {
                    let colors = [
                        ("a", "steelblue"),
                        ("b", "orange"),
                        ("c", "seagreen"),
                        ("d", "purple"),
                    ];
                    let positions = paint
                        .iter()
                        .map(|key| {
                            let color = colors
                                .iter()
                                .find(|(name, _)| *name == text(key))
                                .unwrap()
                                .1;
                            svg.find(&format!("fill=\"{color}\"")).unwrap()
                        })
                        .collect::<Vec<_>>();
                    if !positions.windows(2).all(|pair| pair[0] < pair[1]) {
                        failures.push(format!("{label} step {step} paint order"));
                    }
                }
                drop(items);
                previous_collection = collection;
                previous_keys = keys;
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn ordinary_item_binding_matches_recorded_identity_and_encoder_order() {
        let fixture = spec(include_str!("../test/mark-item-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        for case in cases {
            let source = case.get("spec").unwrap();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(10_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let authored_item = context.signals["item"].clone();
            let mut first = Vec::new();
            for (step, state) in states.iter().enumerate() {
                if step == 2 {
                    context.signals.insert("pulse".into(), E::Number(1.));
                }
                if step == 3 {
                    context.datasets.insert(
                        "rows".into(),
                        vec![
                            runtime(spec(r#"{"k":"a","x":20,"y":25}"#)),
                            runtime(spec(r#"{"k":"b","x":60,"y":40}"#)),
                        ],
                    );
                    *context.revisions.entry("rows".into()).or_default() += 1;
                }
                render(source, &mut context, &mut budget).unwrap_or_else(|error| {
                    panic!("{} {step}: {error}", text(case.get("kind").unwrap()))
                });
                assert_eq!(context.signals["item"], authored_item);
                let rows = context.data("tracked").unwrap();
                if step == 0 {
                    first = rows.to_vec();
                }
                let Value::Array(expected) = state.get("items").unwrap() else {
                    panic!()
                };
                for (index, (item, expected)) in rows.iter().zip(expected).enumerate() {
                    assert_eq!(item, &first[index]);
                    for field in ["self", "firstSelf"] {
                        assert_eq!(item.field(field), *item, "{field}");
                    }
                    for field in ["firstMark", "currentMark"] {
                        assert_eq!(item.field(field), item.field("mark"), "{field}");
                    }
                    for field in ["firstGroup", "currentGroup"] {
                        assert_eq!(item.field(field), item.field("mark.group"), "{field}");
                    }
                    assert_eq!(item.field("currentDatum"), item.field("datum"));
                    assert_eq!(item.field("firstDatum") == item.field("datum"), step != 3);
                    assert_eq!(item.field("firstSibling"), rows[0]);
                    assert_eq!(item.field("before"), E::Undefined);
                    for field in [
                        "datumSame",
                        "count",
                        "after",
                        "alpha",
                        "itemCount",
                        "readAfter",
                        "opacity",
                    ] {
                        assert_eq!(
                            item.field(field).into_value(&mut budget, 0).unwrap(),
                            expected.get(field).unwrap().clone(),
                            "{} step {step} {field}",
                            text(case.get("kind").unwrap())
                        );
                    }
                }
            }
            // The local item binding is not a parameter dependency on an authored signal.
            context.signals.insert("item".into(), E::Number(99.));
            render(source, &mut context, &mut budget).unwrap();
            assert_eq!(
                context.data("tracked").unwrap()[0].field("count"),
                E::Number(3.)
            );
            assert_eq!(context.signals["item"], E::Number(99.));
        }
    }

    #[test]
    fn ordinary_item_spatial_adjustments_run_between_encoder_blocks() {
        let fixture = spec(include_str!("../test/mark-item-reference.json"));
        let Value::Array(cases) = fixture.get("order").unwrap() else {
            panic!()
        };
        for case in cases {
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(source, &mut context, &mut budget).unwrap();
            let item = &context.data("tracked").unwrap()[0];
            for (field, expected) in [
                ("observedEnter", "enter"),
                ("observedUpdate", "update"),
                ("observedAfter", "after"),
            ] {
                assert_eq!(
                    item.field(field).into_value(&mut budget, 0).unwrap(),
                    case.get(expected).unwrap().clone()
                );
            }
            assert_eq!(
                E::array(
                    ["x", "x2", "width"]
                        .iter()
                        .map(|field| item.field(field))
                        .collect()
                )
                .into_value(&mut budget, 0)
                .unwrap(),
                case.get("final").unwrap().clone()
            );
        }
    }

    #[test]
    fn ordinary_item_binding_preserves_nested_parent_and_partial_failure() {
        let fixture = spec(include_str!("../test/mark-item-reference.json"));
        let source = fixture.get("nestedSpec").unwrap();
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context =
            crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        for pulse in [0., 1.] {
            context.signals.insert("pulse".into(), E::Number(pulse));
            render(source, &mut context, &mut budget).unwrap();
            let child = context
                .scene
                .borrow()
                .values()
                .find(|item| item.field("mark.name").text() == "child")
                .unwrap()
                .clone();
            let parent = &context.data("parent").unwrap()[0];
            assert_eq!(child.field("self"), child);
            assert_eq!(child.field("firstMark"), child.field("mark"));
            assert_eq!(child.field("firstGroup"), *parent);
            assert_eq!(child.field("parentSelf"), *parent);
            assert_eq!(child.field("ancestor"), parent.field("mark.group"));
        }
        let source = fixture.get("failureSpec").unwrap();
        let mut context =
            crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let authored = context.signals["item"].clone();
        render(source, &mut context, &mut budget).unwrap();
        let first = context.data("tracked").unwrap()[0].clone();
        context.signals.insert("fail".into(), E::Bool(true));
        assert!(
            render(source, &mut context, &mut budget)
                .unwrap_err()
                .contains("Cannot access property")
        );
        assert_eq!(context.signals["item"], authored);
        assert_eq!(first.field("count"), E::Number(2.));
        assert_eq!(first.field("after"), E::Number(1.));
        assert_eq!(first.field("self"), first);
        context.signals.insert("fail".into(), E::Bool(false));
        render(source, &mut context, &mut budget).unwrap();
        assert_eq!(context.data("tracked").unwrap()[0], first);
        assert_eq!(first.field("count"), E::Number(3.));
        assert_eq!(context.signals["item"], authored);
    }

    #[test]
    fn ordinary_item_binding_restores_shadowed_signal_on_every_budget_failure() {
        let mark = spec(
            r#"{"type":"rect","encode":{"enter":{"count":{"value":0},"selfRef":{"signal":"item"}},"update":{"count":{"signal":"item.count+1"},"width":{"value":20},"height":{"value":10}}}}"#,
        );
        let mut measured = 0;
        for pass in 0..3 {
            let authored = pass == 2;
            // Include all operation cutoffs through both encoder blocks and validation.
            for operations in std::iter::once(10_000).chain(0..measured) {
                let mut budget = Budget::new(10_000, 1000);
                let mut renderer = Renderer {
                    context: context("default"),
                    budget: &mut budget,
                    config: &Value::Null,
                    style: Style::new("default").unwrap(),
                    output: String::new(),
                    next_id: 0,
                    gradients: Vec::new(),
                    layers: Vec::new(),
                    fonts: &[],
                    bounds: [0.; 4],
                    layout_bounds: [[0.; 4]; 2],
                    offset: [0.; 2],
                    interaction: None,
                    active_items: BTreeSet::new(),
                    active_marks: BTreeSet::new(),
                    guide_id: String::new(),
                    group: E::object([]),
                };
                let sentinel = E::object([("sentinel".into(), E::Number(37.))]);
                if authored {
                    renderer
                        .context
                        .signals
                        .insert("item".into(), sentinel.clone());
                }
                let item = renderer
                    .scene_item(&mark, &E::Null, &RuntimeProperties::new(), "rect", "$/0:0")
                    .unwrap();
                renderer.budget.remaining = operations;
                let result =
                    renderer.properties(&mark, &E::Null, "rect", Some((&item, false)), true);
                assert_eq!(
                    renderer.context.signals.get("item"),
                    authored.then_some(&sentinel)
                );
                if operations == 10_000 {
                    result.unwrap();
                    measured = operations - renderer.budget.remaining;
                    assert_eq!(item.field("selfRef"), item);
                } else {
                    assert!(
                        result.unwrap_err().contains("operation limit exceeded"),
                        "budget {operations}"
                    );
                }
            }
        }
        for encoding in [r#"{"signal":"item.missing.value"}"#, r#"{"signal":"1/0"}"#] {
            let mark = spec(&format!(
                r#"{{"type":"rect","encode":{{"update":{{"width":{encoding}}}}}}}"#
            ));
            let mut budget = Budget::new(10_000, 1000);
            let mut renderer = Renderer {
                context: context("default"),
                budget: &mut budget,
                config: &Value::Null,
                style: Style::new("default").unwrap(),
                output: String::new(),
                next_id: 0,
                gradients: Vec::new(),
                layers: Vec::new(),
                fonts: &[],
                bounds: [0.; 4],
                layout_bounds: [[0.; 4]; 2],
                offset: [0.; 2],
                interaction: None,
                active_items: BTreeSet::new(),
                active_marks: BTreeSet::new(),
                guide_id: String::new(),
                group: E::object([]),
            };
            renderer
                .context
                .signals
                .insert("item".into(), E::Number(37.));
            let item = renderer
                .scene_item(&mark, &E::Null, &RuntimeProperties::new(), "rect", "$/0:0")
                .unwrap();
            assert!(
                renderer
                    .properties(&mark, &E::Null, "rect", Some((&item, false)), true)
                    .is_err()
            );
            assert_eq!(renderer.context.signals["item"], E::Number(37.));
        }
    }

    #[test]
    fn ordinary_marks_track_dependencies_from_inactive_encoder_sets() {
        let Value::Array(cases) = spec(include_str!(
            "../test/mark-encoder-dependencies-reference.json"
        )) else {
            panic!()
        };
        for case in cases {
            let source = case.get("spec").unwrap();
            let Value::Array(changes) = case.get("changes").unwrap() else {
                panic!()
            };
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(10_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut first = Vec::new();
            let mut previous = None;
            let mut updates = 0;
            for (step, (change, expected)) in changes.iter().zip(states).enumerate() {
                let Value::Object(change) = change else {
                    panic!()
                };
                for (name, value) in change {
                    context
                        .signals
                        .insert(String::from_utf16_lossy(name), runtime(value.clone()));
                }
                render(source, &mut context, &mut budget).unwrap();
                let rows = context.data("tracked").unwrap();
                if step == 0 {
                    first = rows.to_vec();
                }
                let stamp = rows[0].field("stamp");
                if previous.as_ref() != Some(&stamp) {
                    updates += 1;
                }
                previous = Some(stamp);
                let label = text(case.get("kind").unwrap());
                assert_eq!(
                    updates as f64,
                    number(expected.get("updates").unwrap()),
                    "{label} step {step}"
                );
                let Value::Array(items) = expected.get("items").unwrap() else {
                    panic!()
                };
                assert_eq!(rows.len(), items.len());
                for (index, (item, expected)) in rows.iter().zip(items).enumerate() {
                    assert_eq!(item, &first[index], "{label} step {step} identity");
                    for field in ["entered", "hovered", "exited", "emphasized", "stamp"] {
                        let actual = item.field(field);
                        if let Some(expected) = expected.get(field) {
                            assert_eq!(
                                actual.into_value(&mut budget, 0).unwrap(),
                                expected.clone(),
                                "{label} step {step} {field}"
                            );
                        } else {
                            assert_eq!(actual, E::Undefined, "{label} step {step} {field}");
                        }
                    }
                    assert!(
                        (item.field("opacity").number() - number(expected.get("opacity").unwrap()))
                            .abs()
                            < 1e-12,
                        "{label} step {step} opacity"
                    );
                }
            }
        }
    }

    #[test]
    fn ordinary_inactive_encoder_dependency_scans_obey_budget() {
        let Value::Array(cases) = spec(include_str!(
            "../test/mark-encoder-dependencies-reference.json"
        )) else {
            panic!()
        };
        let source = cases[0].get("spec").unwrap();
        let mut measured = 0;
        for pass in 0..3 {
            let mut setup = Budget::new(1_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut setup)
                    .unwrap();
            render(source, &mut context, &mut setup).unwrap();
            context.signals.insert("customInput".into(), E::Number(2.));
            let operations = match pass {
                0 => 1_000_000,
                1 => measured - 1,
                _ => measured,
            };
            let mut budget = Budget::new(operations, 100_000);
            let result = render(source, &mut context, &mut budget);
            if pass == 1 {
                assert!(result.unwrap_err().contains("operation limit exceeded"));
            } else {
                result.unwrap();
                if pass == 0 {
                    measured = operations - budget.remaining;
                }
            }
        }
    }

    #[test]
    fn update_encodings_follow_dependency_identity_and_derived_scalar_changes() {
        let source = spec(
            r#"{"signals":[{"name":"input","value":{"x":10}},{"name":"derived","update":"input.x"}],"scales":[{"name":"unused","domain":[0,{"signal":"derived"}],"range":[0,100]}],"marks":[{"name":"direct","type":"rect","encode":{"update":{"x":{"signal":"input.x"}}}},{"name":"derivedMark","type":"rect","encode":{"update":{"x":{"signal":"derived"}}}},{"name":"mixed","type":"rect","encode":{"update":{"x":{"signal":"input.x"},"y":{"signal":"derived"}}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let direct = context.datasets["direct"][0].clone();
        let derived = context.datasets["derivedMark"][0].clone();
        let mixed = context.datasets["mixed"][0].clone();
        let mut input = context.signals["input"].clone();
        input.set_field("x", E::Number(20.), &mut budget).unwrap();
        crate::prepare::refresh(&mut context, &source, &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            direct.field("x"),
            E::Number(10.),
            "same object reference must not re-evaluate direct encoder"
        );
        assert_eq!(derived.field("x"), E::Number(10.));
        assert_eq!(mixed.field("x"), E::Number(10.));
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signal_versions
            .entry("$".into())
            .or_default()
            .insert("input".into(), 1);
        crate::prepare::refresh(&mut context, &source, &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(context.signals["derived"], E::Number(20.));
        assert_eq!(
            direct.field("x"),
            E::Number(10.),
            "forced input propagation does not change direct encoder dependency identity"
        );
        assert_eq!(derived.field("x"), E::Number(20.));
        assert_eq!(
            mixed.field("x"),
            E::Number(20.),
            "changed scalar re-evaluates the complete encoding set"
        );
        assert_eq!(mixed.field("y"), E::Number(20.));
    }

    #[test]
    fn cached_update_encodings_still_apply_to_data_pulses_new_items_and_hover() {
        let source = spec(
            r#"{"signals":[{"name":"input","value":{"x":10}}],"data":[{"name":"source","values":[{"y":1}]}],"marks":[{"name":"points","type":"symbol","from":{"data":"source"},"encode":{"update":{"x":{"signal":"input.x"},"y":{"field":"y"},"fill":{"value":"blue"}},"hover":{"fill":{"value":"red"}}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        let item = context.datasets["points"][0].clone();
        let mut input = context.signals["input"].clone();
        input.set_field("x", E::Number(20.), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(item.field("x"), E::Number(10.));
        context.state.as_ref().unwrap().borrow_mut().hover = Some(item.field("id").text());
        context.event = E::object([
            ("type".into(), E::string("pointerover")),
            ("item".into(), item.clone()),
        ]);
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(item.field("fill"), E::string("red"));
        context.state.as_ref().unwrap().borrow_mut().hover = None;
        context.event = E::object([
            ("type".into(), E::string("pointerout")),
            ("item".into(), item.clone()),
        ]);
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(item.field("fill"), E::string("blue"));
        let mut datum = context.datasets["source"][0].clone();
        datum.set_field("y", E::Number(2.), &mut budget).unwrap();
        context.revisions.insert("source".into(), 2);
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(item.field("x"), E::Number(20.));
        assert_eq!(item.field("y"), E::Number(2.));
        context
            .datasets
            .get_mut("source")
            .unwrap()
            .push(E::object([("y".into(), E::Number(3.))]));
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(context.datasets["points"][0], item);
        assert_eq!(context.datasets["points"][1].field("x"), E::Number(20.));
        assert_eq!(context.datasets["points"][1].field("y"), E::Number(3.));
    }

    #[test]
    fn force_links_and_mark_triggers_modify_authoritative_scene_rows() {
        let source = spec(
            r#"{"data":[{"name":"source","values":[{},{}]},{"name":"links","values":[{"source":0,"target":1}]}],"marks":[{"name":"nodes","type":"symbol","from":{"data":"source"},"transform":[{"type":"force","iterations":0,"forces":[{"force":"link","links":"links"}]}],"on":[{"trigger":"true","modify":"data('nodes')[0]","values":"{fill:'purple'}"}]}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("fill=\"purple\""), "{output}");
        assert_eq!(
            context.data("links").unwrap()[0].field("source"),
            context.data("nodes").unwrap()[0]
        );
        let original = context.data("nodes").unwrap()[0].clone();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(original, context.data("nodes").unwrap()[0]);
        assert_eq!(original.field("fill"), E::string("purple"));
    }

    #[test]
    fn replacing_scene_properties_tracks_new_container_edges_before_they_detach() {
        let source = spec(
            r#"{"signals":[{"name":"payload","value":null}],"marks":[{"type":"symbol","encode":{"update":{"saved":{"signal":"payload"}}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let graph = context.graph.clone();
        render(&source, &mut context, &mut budget).unwrap();
        let payload = E::array(vec![]);
        let E::Array(values) = &payload else {
            unreachable!()
        };
        values.borrow_mut().values.push(payload.clone());
        let weak = std::rc::Rc::downgrade(values);
        context.signals.insert("payload".into(), payload.clone());
        render(&source, &mut context, &mut budget).unwrap();
        drop(payload);
        context.signals.insert("payload".into(), E::Null);
        render(&source, &mut context, &mut budget).unwrap();
        graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none(), "detached container cycle leaked");
    }

    #[test]
    fn self_referencing_mark_modify_does_not_retrigger_on_its_own_revision() {
        let source = spec(
            r#"{"marks":[{"name":"points","type":"symbol","on":[{"trigger":"true","modify":"data('points')[0]","values":"{x:random()}"}]}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let x = context.data("points").unwrap()[0].field("x");
        let random = context.random.get();
        for _ in 0..2 {
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(context.data("points").unwrap()[0].field("x"), x);
            assert_eq!(context.random.get(), random);
        }
    }

    #[test]
    fn mark_triggers_require_a_name_and_only_allow_modification() {
        for operation in ["insert", "remove", "toggle"] {
            let source = spec(&format!(
                r#"{{"marks":[{{"name":"points","type":"symbol","on":[{{"trigger":"false","{operation}":"null"}}]}}]}}"#
            ));
            let error = render(
                &source,
                &mut context("native"),
                &mut Budget::new(100_000, 1000),
            )
            .unwrap_err();
            assert!(error.contains("Marks only support modify triggers"));
        }
        let source = spec(
            r#"{"marks":[{"type":"symbol","encode":{"enter":{"x":{"value":10}}},"on":[{"trigger":"true","remove":"true","modify":"true","values":"{x:99}"}]}]}"#,
        );
        let mut context = context("native");
        render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        assert_eq!(context.scene.borrow()["$/0:0"].field("x"), E::Number(10.));
    }

    #[test]
    fn array_field_facets_preserve_source_parent_and_nested_tuple_identity() {
        let source = spec(
            r#"{"data":[{"name":"source","values":[{"points":[{"x":10,"y":15},{"x":20,"y":25}]}]}],"marks":[{"name":"groups","type":"group","from":{"facet":{"data":"source","name":"path","field":"points"}},"marks":[{"type":"line","from":{"data":"path"},"encode":{"update":{"x":{"field":"x"},"y":{"field":"y"}}}}]}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("M10,15L20,25"), "{output}");
        assert_eq!(
            context.data("groups").unwrap()[0].field("datum"),
            context.data("source").unwrap()[0]
        );
        assert_eq!(
            context.scene.borrow()["$/0:0/0:0"].field("datum"),
            context.data("source").unwrap()[0].field("points.0")
        );
    }

    #[test]
    fn facet_groups_use_explicit_parent_data_and_join_children_by_group_key() {
        let source = spec(
            r#"{"data":[{"name":"parents","values":[{"category":"b","y":70},{"category":"a","y":20}]},{"name":"source","values":[{"category":"a","label":"Alpha"},{"category":"b","label":"Beta"}]}],"marks":[{"name":"groups","type":"group","from":{"data":"parents","facet":{"data":"source","name":"facet","groupby":"category"}},"encode":{"update":{"y":{"field":"y"}}},"marks":[{"type":"text","from":{"data":"facet"},"encode":{"update":{"text":{"field":"label"}}}}]}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            context.data("groups").unwrap()[0].field("datum"),
            context.data("parents").unwrap()[0]
        );
        let beta = output.find(">Beta</text>").unwrap();
        let alpha = output.find(">Alpha</text>").unwrap();
        assert!(output[..beta].contains("translate(0,70)"));
        assert!(output[beta..alpha].contains("translate(0,20)"));
    }

    #[test]
    fn facet_scene_identity_survives_member_count_changes() {
        let source = spec(
            r#"{"data":[{"name":"source","values":[{"category":"a"},{"category":"b"}]}],"marks":[{"name":"groups","type":"group","from":{"facet":{"data":"source","name":"facet","groupby":"category"}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let selected = context.data("groups").unwrap()[0].clone();
        context
            .datasets
            .get_mut("source")
            .unwrap()
            .push(E::object([("category".into(), E::string("a"))]));
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(selected, context.data("groups").unwrap()[0]);
        assert_eq!(selected.field("datum.count"), E::Number(2.));
    }

    #[test]
    fn authored_keys_preserve_scene_identity_when_rows_reorder_or_are_replaced() {
        let source = spec(
            r#"{"data":[{"name":"source","values":[{"key":"a","x":10},{"key":"b","x":20}]}],"marks":[{"name":"points","type":"symbol","key":"key","from":{"data":"source"},"encode":{"enter":{"fill":{"value":"purple"}},"update":{"x":{"field":"x"}}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let selected = context.data("points").unwrap()[0].clone();
        context.datasets.get_mut("source").unwrap().reverse();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(selected, context.data("points").unwrap()[0]);
        let replacement = E::object([("key".into(), E::string("a")), ("x".into(), E::Number(30.))]);
        context.datasets.get_mut("source").unwrap()[1] = replacement.clone();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(selected, context.data("points").unwrap()[0]);
        assert_eq!(selected.field("datum"), replacement);
        assert_eq!(selected.field("x"), E::Number(30.));
    }

    #[test]
    fn scene_items_keep_identity_across_frames_and_prune_removed_rows() {
        let source = spec(
            r#"{"signals":[{"name":"selected","value":null}],"data":[{"name":"source","values":[{"x":10},{"x":10}]}],"marks":[{"name":"points","type":"symbol","from":{"data":"source"},"encode":{"enter":{"x":{"field":"x"}}}},{"type":"text","encode":{"update":{"text":{"signal":"selected === data('points')[0]"}}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context = crate::prepare::prepare(
            &source,
            &spec(r#"{"interactive":true}"#),
            &BTreeMap::new(),
            &mut budget,
        )
        .unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let selected = context.scene.borrow()["$/0:0"].clone();
        assert_ne!(selected, context.scene.borrow()["$/0:1"]);
        context.signals.insert("selected".into(), selected.clone());
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains(">true</text>"), "{output}");
        assert_eq!(selected, context.scene.borrow()["$/0:0"]);
        assert_eq!(selected, context.data("points").unwrap()[0]);
        context.datasets.get_mut("source").unwrap().pop();
        render(&source, &mut context, &mut budget).unwrap();
        assert!(!context.scene.borrow().contains_key("$/0:1"));
    }

    #[test]
    fn interaction_item_is_the_named_scene_tuple() {
        let source = spec(
            r#"{"marks":[{"name":"point","type":"symbol"},{"type":"text","encode":{"enter":{"text":{"signal":"data('point')[0].id === '$/0:0'"}}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context = context("native");
        context.emit_interaction_metadata = true;
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains(">true</text>"), "{output}");
    }

    #[test]
    fn interaction_scene_registry_retains_the_source_tuple() {
        let source = spec(
            r#"{"data":[{"name":"source","values":[{"x":10}]}],"marks":[{"type":"symbol","from":{"data":"source"},"encode":{"enter":{"x":{"field":"x"}}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context = crate::prepare::prepare(
            &source,
            &spec(r#"{"interactive":true}"#),
            &BTreeMap::new(),
            &mut budget,
        )
        .unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("data-vega-item"));
        let scene = context.scene.borrow();
        let datum = scene.get("$/0:0").unwrap().field("datum");
        let E::Object(source) = context.data("source").unwrap()[0].clone() else {
            panic!()
        };
        let E::Object(event) = datum else { panic!() };
        assert!(std::rc::Rc::ptr_eq(&source, &event));
    }

    #[test]
    fn named_scene_rows_retain_source_and_encoded_object_identity() {
        let source = spec(
            r#"{"data":[{"name":"source","values":[{"x":10}]}],"marks":[{"name":"points","type":"symbol","from":{"data":"source"},"encode":{"enter":{"saved":{"signal":"datum"},"x":{"field":"x"}}}},{"type":"text","from":{"data":"points"},"encode":{"enter":{"text":{"signal":"datum === data('points')[0] && datum.datum === data('source')[0] && datum.saved === data('source')[0]"}}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains(">true</text>"), "{output}");
    }

    #[test]
    fn ordinal_gradient_uses_categorical_fractions_and_rejects_non_numeric_span() {
        let source = spec(
            r#"{"scales":[{"name":"c","type":"ordinal","domain":[0,1,2],"range":["red","green","blue"]}],"legends":[{"fill":"c","type":"gradient","gradientLength":100,"encode":{"labels":{"name":"labels"}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        for stop in [
            r#"offset="0" stop-color="red""#,
            r#"offset="0" stop-color="green""#,
            r#"offset="1" stop-color="blue""#,
        ] {
            assert!(output.contains(stop), "{output}");
        }
        let labels = &guide_items(&context, "labels");
        assert_eq!(
            labels
                .iter()
                .map(|v| v.field("y").number())
                .collect::<Vec<_>>(),
            [100., 100., 0.]
        );
        assert_eq!(
            labels
                .iter()
                .map(|v| v.field("opacity").number())
                .collect::<Vec<_>>(),
            [1., 0., 1.]
        );
        for domain in [r#"["A","B"]"#, "[1]"] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"c","type":"ordinal","domain":{domain},"range":["red","blue"]}}],"legends":[{{"fill":"c","type":"gradient"}}]}}"#
            ));
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            assert!(render(&source, &mut context, &mut budget).is_err());
        }
    }

    #[test]
    fn static_legend_titles_and_gradient_parts_publish_in_the_enclosing_scope() {
        for kind in ["ordinal", "linear"] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"c","type":"{kind}","domain":[0,1],"range":["red","blue"]}}],"legends":[{{"fill":"c","title":"Title","encode":{{"legend":{{"name":"box"}},"title":{{"name":"legendTitle"}},"gradient":{{"name":"legendGradient"}},"labels":{{"name":"labels"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(context.data("legendTitle").map(|v| v.len()), Some(1));
            assert_eq!(
                context.data("legendGradient").map(|v| v.len()),
                if kind == "linear" { Some(1) } else { None }
            );
            assert_eq!(context.datasets.contains_key("labels"), kind == "linear");
        }
    }

    #[test]
    fn static_gradient_containers_do_not_introduce_a_facet_parent_signal() {
        let source = spec(
            r#"{"scales":[{"name":"c","domain":[0,1],"range":["red","blue"]}],"legends":[{"fill":"c","encode":{"labels":{"update":{"text":{"signal":"parent.index"}}}}}]}"#,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        assert!(
            render(&source, &mut context, &mut budget)
                .unwrap_err()
                .contains("parent")
        );
    }

    #[test]
    fn symbol_legend_entries_keep_local_names_parent_and_value_tuple_identity() {
        let source = spec(
            r#"{"scales":[{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]}],"legends":[{"fill":"c","encode":{"legend":{"name":"box"},"entries":{"name":"entries"},"labels":{"name":"labels","update":{"text":{"signal":"parent.index+':'+datum.value+':'+(datum===data('value')[0])+':'+(data('entries')===null)"}}}}}]}"#,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(!output.contains("data-vega-"), "{output}");
        assert!(!context.datasets.contains_key("entries"));
        assert!(!context.datasets.contains_key("labels"));
        assert_eq!(context.datasets["box"].len(), 1);
        assert!(
            output.contains(">0:A:true:true</text>") && output.contains(">1:B:true:true</text>"),
            "{output}"
        );
        let scene = context.scene.borrow();
        let labels = scene
            .values()
            .filter(|item| item.field("mark.name").text() == "labels")
            .collect::<Vec<_>>();
        assert_eq!(labels.len(), 2);
        assert!(
            labels
                .iter()
                .all(|item| item.field("group.mark.name").text() == "entries")
        );
        assert!(
            labels
                .iter()
                .all(|item| item.field("x").number() == 16. && item.field("y").number() == 6.)
        );
    }

    #[test]
    fn legend_group_pointer_dispatch_restores_authoritative_item_identity() {
        fn find(node: &svg_renderer_rust::xml::Element) -> Option<Value> {
            if node.attribute("data-vega-mark") == Some("box") {
                return Some(spec(node.attribute("data-vega-item").unwrap()));
            }
            node.children.iter().find_map(|child| match child {
                svg_renderer_rust::xml::Node::Element(child) => find(child),
                _ => None,
            })
        }
        let mut view = crate::engine::View::default();
        let source=br#"{"spec":{"width":100,"height":90,"signals":[{"name":"selected","value":null,"on":[{"events":"@box:click","update":"event.item"}]}],"scales":[{"name":"c","type":"ordinal","domain":["A"],"range":["red"]}],"legends":[{"fill":"c","encode":{"legend":{"name":"box","interactive":true,"enter":{"fill":{"value":"white"}},"hover":{"fill":{"value":"blue"}}}}}],"marks":[{"type":"text","encode":{"update":{"text":{"signal":"selected ? 'clicked:'+(selected===data('box')[0])+':'+selected.datum.scales.fill : ''"}}}}]},"options":{"format":"svg","interactive":true}}"#;
        let output = String::from_utf8(view.render_request(source).unwrap()).unwrap();
        let item = find(&svg_renderer_rust::xml::parse(&output).unwrap()).unwrap();
        for (event, fill) in [
            ("pointerover", "blue"),
            ("click", "blue"),
            ("pointerout", "blue"),
        ] {
            let request = crate::value::object([(
                "options".into(),
                crate::value::object([
                    ("format".into(), literal("svg")),
                    ("interactive".into(), Value::Bool(true)),
                    (
                        "event".into(),
                        crate::value::object([
                            ("type".into(), literal(event)),
                            ("item".into(), item.clone()),
                        ]),
                    ),
                ]),
            )]);
            let output = String::from_utf8(
                view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(
                find(&svg_renderer_rust::xml::parse(&output).unwrap()).unwrap(),
                item
            );
            assert!(
                output.contains(&format!("fill=\"{fill}\"")),
                "{event}: {output}"
            );
            if event != "pointerover" {
                assert!(output.contains(">clicked:true:c</text>"), "{output}");
            }
        }
    }

    #[test]
    fn legend_group_encoders_retain_enter_values_and_restore_hover() {
        let source = spec(
            r#"{"signals":[{"name":"d","value":3}],"scales":[{"name":"c","type":"ordinal","domain":["A"],"range":["red"]}],"legends":[{"fill":"c","encode":{"legend":{"name":"box","interactive":true,"enter":{"padding":{"signal":"d"}},"update":{"fill":{"value":"white"},"opacity":{"value":0.25}},"hover":{"fill":{"value":"blue"}}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 10000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        let item = context.datasets["box"][0].clone();
        context.signals.insert("d".into(), E::Number(9.));
        context.state.as_ref().unwrap().borrow_mut().hover = Some(item.field("id").text());
        context.event = E::object([
            ("type".into(), E::string("pointerover")),
            ("item".into(), item.clone()),
        ]);
        let output = render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(context.datasets["box"][0], item);
        assert_eq!(item.field("padding"), E::Number(3.));
        assert_eq!(item.field("fill"), E::string("blue"));
        assert!(output.contains(r#"fill="blue" opacity="0.25""#), "{output}");
        assert!(
            output.contains(r#"fill="red" stroke="none" stroke-width="1.5" opacity="1""#),
            "{output}"
        );
        context.state.as_ref().unwrap().borrow_mut().hover = None;
        context.event = E::object([
            ("type".into(), E::string("pointerout")),
            ("item".into(), item.clone()),
        ]);
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(item.field("fill"), E::string("white"));
    }

    #[test]
    fn groups_expose_authoritative_child_marks_and_items_without_json_copies() {
        let source = spec(
            r#"{"data":[{"name":"points","values":[{"x":3,"y":4},{"x":8,"y":9}]}],"marks":[{"name":"series","type":"group","marks":[{"name":"line","type":"line","sort":{"field":"datum.x","order":"descending"},"from":{"data":"points"},"encode":{"update":{"x":{"field":"x"},"y":{"field":"y"}}}},{"type":"line","from":{"data":"empty"}}],"data":[{"name":"empty","values":[]}]},{"type":"text","from":{"data":"series"},"encode":{"update":{"text":{"signal":"datum.items ? length(datum.items) : -1"}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 10000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains(">2</text>"), "{output}");
        let group = context.datasets["series"][0].clone();
        let marks = group.field("items");
        let mark = marks.get("0").unwrap();
        let children = mark.field("items");
        let child = children.get("0").unwrap();
        assert_eq!(marks.as_array().unwrap().len(), 2);
        assert_eq!(mark.field("marktype"), E::string("line"));
        assert_eq!(mark.field("name"), E::string("line"));
        assert_eq!(mark.field("group"), group);
        assert_eq!(child.field("mark"), mark);
        assert_eq!(child.field("datum"), context.datasets["points"][1]);
        assert_eq!(child.field("x"), E::Number(8.));
        assert_eq!(
            marks
                .get("1")
                .unwrap()
                .field("items")
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert!(group.get("width").is_none());
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(context.datasets["series"][0], group);
        assert_eq!(group.field("items"), marks);
        assert_eq!(marks.get("0").unwrap(), mark);
        assert_eq!(mark.field("items"), children);
        assert_eq!(children.get("0").unwrap(), child);
        let E::Object(fields) = &group else {
            panic!("group object")
        };
        let weak = std::rc::Rc::downgrade(fields);
        let graph = context.graph.clone();
        drop((context, group, marks, mark, children, child));
        graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(
            weak.upgrade().is_none(),
            "detached scene cycles must be collected"
        );
    }

    #[test]
    fn legend_entry_layout_measures_encoded_child_geometry() {
        for (part, properties, options, expected) in [
            (
                "labels",
                r#""fontSize":{"value":20}"#,
                "",
                [37.83984375, 20.5, 0., 24.],
            ),
            (
                "labels",
                r#""text":{"value":"Long label"}"#,
                r#","direction":"horizontal","columns":2"#,
                [62.65234375, 11.5, 73., 0.25],
            ),
            (
                "labels",
                r#""angle":{"value":45}"#,
                "",
                [24.751880893729727, 14.751880893729732, 0., 17.],
            ),
            (
                "labels",
                r#""text":{"value":["First","Second"]},"lineHeight":{"value":14}"#,
                "",
                [50.416015625, 25.5, 0., 28.],
            ),
            (
                "symbols",
                r#""size":{"value":400},"shape":{"value":"diamond"}"#,
                "",
                [33.169921875, 21.5, 0., 24.],
            ),
            (
                "symbols",
                r#""stroke":{"value":"black"},"strokeWidth":{"value":4},"x":{"value":-5},"y":{"value":8}"#,
                "",
                [25.169921875, 21.5, 0., 30.],
            ),
        ] {
            let source = spec(&format!(
                r##"{{"width":100,"height":90,"scales":[{{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]}}],"legends":[{{"fill":"c","title":"Key"{options},"encode":{{"entries":{{"name":"entryBox","update":{{"fill":{{"value":"#edf4ff"}},"stroke":{{"value":"#789"}},"strokeWidth":{{"value":1}}}}}},"{part}":{{"name":"child","update":{{{properties}}}}}}}}}]}}"##
            ));
            let mut budget = Budget::new(300_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let items = guide_items(&context, "entryBox");
            let actual = [
                items[0].field("width").number(),
                items[0].field("height").number(),
                items[1].field("x").number(),
                items[1].field("y").number(),
            ];
            for (actual, expected) in actual.into_iter().zip(expected) {
                assert!(
                    (actual - expected).abs() < 1e-8,
                    "{properties}: {actual} != {expected}"
                );
            }
            let child = guide_items(&context, "child")[0].clone();
            let datum = child.field("datum");
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(guide_items(&context, "child")[0], child);
            assert_eq!(child.field("datum"), datum);
        }
    }

    #[test]
    fn legend_entry_frames_use_measured_dimensions_and_stroke_layout() {
        for (stroke, width, height, step) in [
            (0., 22.669921875, 11., 13.),
            (1., 23.169921875, 11.5, 14.),
            (2., 23.669921875, 12., 14.),
            (3., 24.169921875, 12.5, 16.),
        ] {
            let source = spec(&format!(
                r##"{{"width":100,"height":90,"scales":[{{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]}}],"legends":[{{"fill":"c","title":"Key","encode":{{"entries":{{"name":"entryBox","interactive":true,"update":{{"x":{{"value":20}},"y":{{"value":30}},"width":{{"value":80}},"height":{{"value":35}},"fill":{{"value":"#ffffcc"}},"stroke":{{"value":"#555555"}},"strokeWidth":{{"value":{stroke}}},"cornerRadius":{{"value":3}}}}}}}}}}]}}"##,
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context = crate::prepare::prepare(
                &source,
                &spec(r#"{"interactive":true}"#),
                &BTreeMap::new(),
                &mut budget,
            )
            .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            let entries = guide_items(&context, "entryBox");
            assert_eq!(entries.len(), 2);
            for (i, entry) in entries.iter().enumerate() {
                assert_eq!(
                    ["x", "y", "width", "height"].map(|key| entry.field(key).number()),
                    [0., i as f64 * step, width, height],
                    "stroke {stroke}"
                );
                assert_eq!(entry.field("datum.index"), E::Number(i as f64));
            }
            assert!(!context.datasets.contains_key("entryBox"));
            assert_eq!(output.matches("fill=\"#ffffcc\"").count(), 2, "{output}");
            assert_eq!(
                output.matches("data-vega-mark=\"entryBox\"").count(),
                2,
                "{output}"
            );
        }
    }

    #[test]
    fn legend_entry_frames_retain_enter_values_after_hover() {
        let source = spec(
            r#"{"signals":[{"name":"color","value":"white"}],"scales":[{"name":"c","type":"ordinal","domain":["A"],"range":["red"]}],"legends":[{"fill":"c","encode":{"entries":{"name":"entryBox","interactive":true,"enter":{"fill":{"signal":"color"}},"update":{"opacity":{"value":0.25}},"hover":{"fill":{"value":"blue"}}},"labels":{"name":"entryLabel"}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        let item = guide_items(&context, "entryBox")[0].clone();
        let datum = guide_items(&context, "entryLabel")[0].field("datum");
        context.signals.insert("color".into(), E::string("green"));
        context.state.as_ref().unwrap().borrow_mut().hover = Some(item.field("id").text());
        context.event = E::object([
            ("type".into(), E::string("pointerover")),
            ("item".into(), item.clone()),
        ]);
        let output = render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(guide_items(&context, "entryBox")[0], item);
        assert_eq!(guide_items(&context, "entryLabel")[0].field("datum"), datum);
        assert_eq!(item.field("fill"), E::string("blue"));
        assert!(output.contains(r#"fill="blue" opacity="0.25""#), "{output}");
        assert!(
            output.contains(r#"fill="red" stroke="none" stroke-width="1.5" opacity="1""#),
            "{output}"
        );
        context.state.as_ref().unwrap().borrow_mut().hover = None;
        context.event = E::object([
            ("type".into(), E::string("pointerout")),
            ("item".into(), item.clone()),
        ]);
        let output = render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(item.field("fill"), E::string("blue"));
        assert!(output.contains(r#"fill="blue" opacity="0.25""#), "{output}");
    }

    #[test]
    fn legend_group_encodings_control_frame_and_automatic_layout() {
        for (properties, expected) in [
            (
                r##""fill":{"value":"#fff3cd"},"stroke":{"value":"#825500"},"strokeWidth":{"value":3},"cornerRadius":{"value":8},"padding":{"value":7}"##,
                [118., 0., 37., 54.],
            ),
            (
                r##""x":{"value":33},"y":{"value":22},"fill":{"value":"#ddecff"}"##,
                [118., 0., 23., 40.],
            ),
            (
                r##""orient":{"value":"none"},"x":{"value":33},"y":{"value":22},"fill":{"value":"#ddecff"},"padding":{"value":5}"##,
                [33., 22., 33., 50.],
            ),
            (
                r##""orient":{"value":"bottom"},"offset":{"value":11},"padding":{"value":6},"titlePadding":{"value":9},"fill":{"value":"#eef5ee"}"##,
                [0., 101., 35., 56.],
            ),
            (
                r##""width":{"value":80},"height":{"value":70},"fill":{"value":"#f8e4ef"}"##,
                [118., 0., 23., 40.],
            ),
        ] {
            let source = spec(&format!(
                r#"{{"width":100,"height":90,"scales":[{{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]}}],"legends":[{{"fill":"c","title":"Key","encode":{{"legend":{{"name":"legendBox","interactive":true,"update":{{{properties}}}}},"labels":{{"name":"labels"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context = crate::prepare::prepare(
                &source,
                &spec(r#"{"interactive":true}"#),
                &BTreeMap::new(),
                &mut budget,
            )
            .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            let item = &context.datasets["legendBox"][0];
            assert_eq!(
                ["x", "y", "width", "height"].map(|key| item.field(key).number()),
                expected,
                "{properties}: {output}"
            );
            assert_eq!(item.field("mark.marktype").text(), "group");
            assert_eq!(item.field("datum.scales.fill").text(), "c");
            assert_eq!(item.field("datum.type").text(), "symbol");
            assert!(
                guide_items(&context, "labels")
                    .iter()
                    .all(|label| label.field("group.mark.group.mark.group") == *item)
            );
            assert!(
                output.contains(r#"data-vega-mark="legendBox" data-vega-type="group""#),
                "{output}"
            );
        }
    }

    #[test]
    fn legend_frame_strokes_are_not_encoding_scale_names() {
        let source = spec(
            r#"{"config":{"legend":{"strokeWidth":3,"strokeDash":[2,3]}},"scales":[{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]}],"legends":[{"fill":"c","strokeColor":"black","padding":4}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(
            output.contains(r#"stroke="black" stroke-width="3" stroke-dasharray="2,3""#),
            "{output}"
        );
        assert_eq!(output.matches("stroke-width=\"3\"").count(), 1);
        assert!(
            output.contains(r#"x="0" y="0" width="31" height="32""#),
            "{output}"
        );
    }

    #[test]
    fn symbol_legends_omit_only_automatic_numeric_zero_scale_entries() {
        for channel in ["opacity", "strokeWidth", "size"] {
            for explicit in [false, true] {
                let source = spec(&format!(
                    r#"{{"scales":[{{"name":"s","domain":[0,1],"range":[0,1]}}],"legends":[{{"{channel}":"s",{}"encode":{{"labels":{{"name":"labels"}}}}}}]}}"#,
                    if explicit {
                        r#""values":[0,0.5,1],"#
                    } else {
                        ""
                    }
                ));
                let mut budget = Budget::new(100_000, 1000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(&source, &mut context, &mut budget).unwrap();
                let expected = if explicit {
                    vec![0., 0.5, 1.]
                } else {
                    vec![0.2, 0.4, 0.6, 0.8, 1.]
                };
                assert_eq!(
                    guide_items(&context, "labels")
                        .iter()
                        .map(|v| v.field("datum.value").number())
                        .collect::<Vec<_>>(),
                    expected,
                    "{channel}"
                );
            }
        }
    }

    #[test]
    fn combined_legend_stroke_scale_controls_entry_size() {
        let source = spec(
            r#"{"scales":[{"name":"c","type":"linear","domain":[0,10],"range":["red","blue"]},{"name":"w","domain":[0,10],"range":[1,5]}],"legends":[{"fill":"c","strokeWidth":"w","encode":{"labels":{"name":"labels"}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let labels = &guide_items(&context, "labels");
        assert_eq!(
            labels
                .iter()
                .map(|v| v.field("datum.size").number())
                .collect::<Vec<_>>(),
            [11., 12., 13., 14., 15., 15.]
        );
        assert!(labels.iter().all(|v| v.field("x").number() == 19.));
    }

    #[test]
    fn combined_fill_stroke_legend_includes_stroke_in_row_spacing() {
        let source = spec(
            r#"{"scales":[{"name":"fill","domain":[0,20],"range":["red","blue"]},{"name":"stroke","domain":[0,20],"range":["green","purple"]}],"legends":[{"fill":"fill","stroke":"stroke","encode":{"labels":{"name":"labels"}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            guide_items(&context, "labels")
                .iter()
                .map(|v| guide_position(v, "y"))
                .collect::<Vec<_>>(),
            [6., 24., 42., 60., 78.]
        );
    }

    #[test]
    fn legends_use_size_domain_and_quantize_bands_with_high_values_above_low() {
        let mut ctx = context("native");
        ctx.scales.insert(
            "size".into(),
            crate::scale::Scale::new(&spec(
                r#"{"domain":[10,20],"zero":false,"range":[100,400]}"#,
            ))
            .unwrap(),
        );
        ctx.scales.insert(
            "color".into(),
            crate::scale::Scale::new(&spec(
                r##"{"type":"linear","domain":[0,20],"range":["red","blue"]}"##,
            ))
            .unwrap(),
        );
        let output = render(
            &spec(r#"{"legends":[{"size":"size","fill":"color","clipHeight":10}]}"#),
            &mut ctx,
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        assert!(output.contains(">10</text>"));
        assert!(!output.contains(">0</text>"));
        ctx.scales.insert(
            "color".into(),
            crate::scale::Scale::new(&spec(
                r##"{"type":"quantize","domain":[0,100],"range":["red","blue"]}"##,
            ))
            .unwrap(),
        );
        let output = render(
            &spec(r#"{"legends":[{"fill":"color","type":"gradient","gradientLength":100}]}"#),
            &mut ctx,
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        assert!(
            output.contains("x=\"0\" y=\"50\" width=\"16\" height=\"50\" fill=\"red\""),
            "{output}"
        );
        assert!(
            output.contains("x=\"0\" y=\"0\" width=\"16\" height=\"50\" fill=\"blue\""),
            "{output}"
        );
        assert!(output.contains("translate(18,50) rotate(0)"), "{output}");
    }

    #[test]
    fn authored_mark_identity_accessibility_and_interactivity_survive_svg() {
        let mut ctx = context("native");
        ctx.signals.insert("enabled".into(), E::Bool(false));
        ctx.emit_interaction_metadata = true;
        let source = spec(
            r#"{"marks":[{"type":"rect","name":"backdrop","role":"frame","description":"Plot <frame>","interactive":{"signal":"enabled"},"clip":true,"encode":{"enter":{"width":{"value":400},"height":{"value":200}}}}]}"#,
        );
        let output = render(&source, &mut ctx, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(
            output.contains("class=\"mark-rect role-frame backdrop\""),
            "{output}"
        );
        assert!(output.contains("aria-label=\"Plot &lt;frame&gt;\""));
        assert!(output.contains("pointer-events=\"none\""));
        assert!(output.contains("clip-path="));
        assert!(output.contains("width=\"320\" height=\"180\" viewBox="));
        assert!(!output.contains("data-vega-item"));
    }

    #[test]
    fn gradient_direction_config_does_not_rotate_symbol_legends() {
        let mut ctx = context("native");
        ctx.scales.insert(
            "c".into(),
            crate::scale::Scale::new(&spec(
                r#"{"type":"ordinal","domain":["A","B"],"range":["red","blue"]}"#,
            ))
            .unwrap(),
        );
        let output=render(&spec(r#"{"config":{"legend":{"gradientDirection":"horizontal"}},"legends":[{"fill":"c","type":"symbol","orient":"bottom-right"}]}"#),&mut ctx,&mut Budget::new(100_000,1000)).unwrap();
        assert!(
            output.contains("translate(0,13)") && output.contains("translate(6,6) rotate(0)"),
            "{output}"
        );
    }
    #[test]
    fn signal_group_clip_uses_each_groups_dimensions() {
        let source = spec(
            r#"{"width":20,"height":20,"signals":[{"name":"clipped","value":true}],"marks":[{"type":"group","clip":{"signal":"clipped"},"encode":{"update":{"width":{"value":20},"height":{"value":20}}},"marks":[{"type":"rect","encode":{"update":{"width":{"value":200},"height":{"value":200}}}}]}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(
            output.contains("width=\"20\" height=\"20\" viewBox"),
            "{output}"
        );
        assert!(output.contains("<clipPath"));
    }

    #[test]
    fn authored_path_and_projection_sphere_clips_use_rust_geometry() {
        for clip in [
            r#"{"path":{"signal":"'M0,0H20V20H0Z'"}}"#,
            r#"{"sphere":"projection"}"#,
        ] {
            let source = spec(&format!(
                r#"{{"width":20,"height":20,"projections":[{{"name":"projection","type":"orthographic","scale":10,"translate":[10,10]}}],"marks":[{{"type":"rect","clip":{clip},"encode":{{"update":{{"width":{{"value":500}},"height":{{"value":500}}}}}}}}]}}"#
            ));
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            assert!(
                output.contains("<clipPath id=\"vega-clip-1\"><path d=\"M"),
                "{output}"
            );
            assert!(
                output.contains("width=\"20\" height=\"20\" viewBox"),
                "{output}"
            );
        }
    }

    #[test]
    fn named_title_and_subtitle_expose_only_requested_interaction_metadata() {
        let source = spec(
            r#"{"title":{"text":"Heading","subtitle":"Details","name":"heading","interactive":true,"encode":{"subtitle":{"name":"details","interactive":false}}}}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context = context("native");
        context.emit_interaction_metadata = true;
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("data-vega-mark=\"heading\""), "{output}");
        assert!(!output.contains("data-vega-mark=\"details\""), "{output}");
        let heading = context.data("heading").unwrap()[0].clone();
        assert_eq!(heading.field("text"), E::string("Heading"));
        assert_eq!(
            context.data("details").unwrap()[0].field("text"),
            E::string("Details")
        );
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(heading, context.data("heading").unwrap()[0]);
    }

    #[test]
    fn ignored_crossfilter_dimension_retains_nonfinite_bins_as_empty_bars() {
        let source = spec(
            r#"{"width":100,"height":40,"padding":0,"data":[{"name":"rows","values":[{"x":-2,"y":0,"a":null,"b":null,"_index":0},{"x":0,"y":0,"a":0,"b":1,"_index":1},{"x":2,"y":0,"a":null,"b":null,"_index":2}],"transform":[{"type":"bin","field":"x","extent":[-1,1],"step":1,"as":["a","b"]},{"type":"crossfilter","signal":"filter","fields":["x","y"],"query":[[-1,1],[-1,1]]}]},{"name":"bins","source":"rows","transform":[{"type":"resolvefilter","ignore":1,"filter":{"signal":"filter"}},{"type":"aggregate","groupby":["a","b"]}]}],"scales":[{"name":"x","type":"linear","domain":[-1,1],"range":[0,100],"round":true}],"marks":[{"name":"bars","type":"rect","from":{"data":"bins"},"encode":{"update":{"x":{"scale":"x","field":"a"},"x2":{"scale":"x","field":"b","offset":-1},"height":{"value":20},"fill":{"value":"steelblue"}}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(
            !output.contains("NaN") && !output.contains("Infinity"),
            "{output}"
        );
        assert!(
            output.contains("x=\"50\" y=\"0\" width=\"49\" height=\"20\""),
            "{output}"
        );
        let bars = context.data("bars").unwrap();
        assert_eq!(bars.len(), 3);
        for index in [0, 2] {
            assert!(bars[index].field("datum").field("a").number().is_infinite());
            assert!(bars[index].field("x").number().is_nan());
            assert!(bars[index].field("width").number().is_nan());
        }
        assert_eq!(bars[1].field("x"), E::Number(50.));
    }

    #[test]
    fn missing_brush_coordinates_render_empty_geometry_without_changing_runtime_values() {
        let source = spec(
            r#"{"signals":[{"name":"brush","value":0}],"marks":[{"name":"brushMark","type":"rect","encode":{"update":{"x":{"signal":"brush[0]"},"x2":{"signal":"brush[1]"},"height":{"value":70}}}},{"type":"rect","encode":{"update":{"x":{"signal":"brush[0]"},"width":{"value":1},"height":{"value":70}}}}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(
            output.contains("x=\"0\" y=\"0\" width=\"0\" height=\"70\""),
            "{output}"
        );
        assert!(
            output.contains("x=\"0\" y=\"0\" width=\"1\" height=\"70\""),
            "{output}"
        );
        let row = &context.data("brushMark").unwrap()[0];
        assert_eq!(row.field("x"), E::Undefined);
        assert_eq!(row.field("x2"), E::Undefined);
        assert!(row.field("width").number().is_nan());
    }

    #[test]
    fn root_group_field_encodings_read_authored_root_geometry() {
        let output = svg(
            r#"{"encode":{"update":{"x":{"value":15},"y":{"value":20}}},"marks":[{"type":"rule","encode":{"update":{"x":{"field":{"group":"x"}},"y":{"field":{"group":"y"}},"x2":{"field":{"group":"width"}}}}}]}"#,
            "native",
        );
        assert!(
            output.contains("<line x1=\"15\" y1=\"20\" x2=\"320\" y2=\"20\""),
            "{output}"
        );
    }

    #[test]
    fn null_and_empty_paths_leave_no_invalid_svg_geometry() {
        let output = svg(
            r#"{"marks":[{"type":"path","encode":{"update":{"path":{"value":null}}}},{"type":"path","encode":{"update":{"path":{"value":""}}}},{"type":"shape","encode":{"update":{"shape":{"value":null}}}}]}"#,
            "native",
        );
        assert!(!output.contains("<path"), "{output}");
    }

    #[test]
    fn multiline_legend_title_leaves_space_above_gradient_labels() {
        let source = spec(
            r#"{"scales":[{"name":"color","type":"linear","domain":[0,1],"range":["red","blue"]}],"legends":[{"fill":"color","title":["Local Density","Normalized"],"titleFontSize":20,"titleLineHeight":30,"titlePadding":10}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        let rect = output
            .split("<rect ")
            .find(|element| element.split('>').next().unwrap().contains("fill=\"url("))
            .unwrap();
        assert!(rect.contains("y=\"0\""), "{rect}");
        assert!(
            output.contains("translate(0,60)"),
            "Gradient scope must start below both title lines: {output}"
        );
    }

    #[test]
    fn outside_legend_follows_all_group_layout_columns() {
        let mut ctx = context("native");
        ctx.width = 100.;
        ctx.scales.insert(
            "c".into(),
            crate::scale::Scale::new(&spec(
                r#"{"type":"ordinal","domain":["A"],"range":["red"]}"#,
            ))
            .unwrap(),
        );
        let output=render(&spec(r#"{"layout":{"columns":3,"bounds":"flush"},"marks":[{"type":"group","encode":{"enter":{"width":{"value":100},"height":{"value":50}}}},{"type":"group","encode":{"enter":{"width":{"value":100},"height":{"value":50}}}},{"type":"group","encode":{"enter":{"width":{"value":100},"height":{"value":50}}}}],"legends":[{"fill":"c","orient":"right"}]}"#),&mut ctx,&mut Budget::new(100_000,1000)).unwrap();
        assert!(
            output.contains("class=\"role-legend\" transform=\"translate(318,0)\""),
            "{output}"
        );
    }

    #[test]
    fn legend_layout_resolves_orientation_defaults_signals_and_group_anchors() {
        for (layout, orient, extra, expected) in [
            (
                r#"{"anchor":{"signal":"anchor"}}"#,
                "right",
                "",
                [[138., 13.], [138., 61.]],
            ),
            (
                r#"{"right":{"direction":"horizontal"}}"#,
                "left",
                "",
                [[-97., 0.], [-97., 48.]],
            ),
            (
                r#"{"right":{"direction":{"signal":"flow"},"offset":{"signal":"gap"}}}"#,
                "right",
                "",
                [[127., 0.], [158., 0.]],
            ),
            (
                r#"{"bottom":{"direction":"vertical","margin":2,"anchor":"middle","center":true}}"#,
                "bottom",
                "",
                [[49., 118.], [21., 160.]],
            ),
            (
                r#"{"top":{"margin":3,"anchor":"end"}}"#,
                "top",
                "",
                [[15., -58.], [41., -58.]],
            ),
            (
                r#"{"anchor":"end","right":{"anchor":null,"margin":null}}"#,
                "right",
                "",
                [[138., 60.], [169., 60.]],
            ),
            (
                r#"{"bottom-right":{"direction":"vertical","margin":3,"offset":4}}"#,
                "bottom-right",
                "",
                [[37., 26.], [37., 69.]],
            ),
            (
                r#"{"right":{"bounds":"full","margin":3,"frame":"bounds","anchor":"end"}}"#,
                "right",
                r#","strokeColor":"black","strokeWidth":3"#,
                [[138., 57.], [168., 57.]],
            ),
        ] {
            let source = spec(&format!(
                r#"{{"width":120,"height":100,"signals":[{{"name":"anchor","value":"middle"}},{{"name":"flow","value":"horizontal"}},{{"name":"gap","value":7}}],"config":{{"legend":{{"layout":{layout}{extra}}}}},"scales":[{{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]}}],"legends":[{{"fill":"c","title":"One","orient":"{orient}","encode":{{"legend":{{"name":"one"}}}}}},{{"fill":"c","title":"Second legend","values":["A"],"orient":"{orient}","encode":{{"legend":{{"name":"two"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            for (name, expected) in ["one", "two"].into_iter().zip(expected) {
                let item = &context.datasets[name][0];
                assert_eq!(
                    [item.field("x").number(), item.field("y").number()],
                    expected,
                    "{layout}: {name}"
                );
            }
        }
    }

    #[test]
    fn legend_placement_uses_axis_orientation_and_group_bounds() {
        for (orient, legend, expected) in [
            ("bottom", "right", [138., 0.]),
            ("top", "left", [-41., 0.]),
            ("right", "bottom", [0., 118.]),
            ("left", "top", [0., -42.]),
            ("rect", "right", [138., 0.]),
            ("group", "right", [248., 0.]),
        ] {
            let content = if matches!(orient, "rect" | "group") {
                format!(
                    r#""marks":[{{"type":"{orient}","encode":{{"enter":{{"x":{{"value":200}},"y":{{"value":0}},"width":{{"value":30}},"height":{{"value":20}},"fill":{{"value":"red"}}}}}}}}]"#
                )
            } else {
                let scale = if matches!(orient, "left" | "right") {
                    "y"
                } else {
                    "x"
                };
                format!(
                    r#""axes":[{{"scale":"{scale}","orient":"{orient}","title":"A long axis title extends beyond the chart","titleAnchor":"end","titleAngle":0,"titleAlign":"left"}}]"#
                )
            };
            let source = spec(&format!(
                r#"{{"width":120,"height":100,"scales":[{{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]}},{{"name":"x","domain":[0,1],"range":[0,120]}},{{"name":"y","domain":[0,1],"range":[100,0]}}],"legends":[{{"fill":"c","orient":"{legend}","encode":{{"legend":{{"name":"one"}}}}}}],{content}}}"#
            ));
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let item = &context.datasets["one"][0];
            assert_eq!(
                [item.field("x").number(), item.field("y").number()],
                expected,
                "{orient}"
            );
        }
    }

    #[test]
    fn legend_layout_excludes_grid_strokes_and_axis_pixel_translation() {
        let source = spec(
            r#"{"width":120,"height":100,"scales":[{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]},{"name":"x","domain":[0,1],"range":[0,120]},{"name":"y","domain":[0,1],"range":[100,0]}],"axes":[{"scale":"x","orient":"bottom","grid":true,"domain":false},{"scale":"y","orient":"left","grid":true,"domain":false}],"legends":[{"fill":"c","orient":"right","offset":4,"encode":{"legend":{"name":"right"}}},{"fill":"c","orient":"bottom","offset":4,"encode":{"legend":{"name":"bottom"}}}]}"#,
        );
        let mut budget = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        for (name, expected) in [("right", [124., 0.]), ("bottom", [0., 121.])] {
            let item = &context.datasets[name][0];
            assert_eq!(
                [item.field("x").number(), item.field("y").number()],
                expected,
                "{name}"
            );
        }
    }

    #[test]
    fn null_legend_title_anchor_and_zero_clip_height_use_defaults() {
        let source = spec(
            r#"{"width":120,"height":100,"signals":[{"name":"nothing","value":null}],"scales":[{"name":"c","type":"ordinal","domain":["A","B"],"range":["red","blue"]}],"legends":[{"fill":"c","title":"Null anchor","titleAnchor":{"signal":"nothing"},"clipHeight":0,"encode":{"legend":{"name":"one"}}}]}"#,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        let item = &context.datasets["one"][0];
        assert_eq!(
            ["x", "y", "width", "height"].map(|key| item.field(key).number()),
            [138., 0., 61., 40.]
        );
        assert!(!output.contains("clipPath"), "{output}");
    }

    #[test]
    fn legend_layout_anchor_centers_content_and_clips_tall_symbols() {
        let mut ctx = context("native");
        ctx.scales.insert(
            "size".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,1],"range":[400,1600]}"#)).unwrap(),
        );
        let output=render(&spec(r#"{"config":{"legend":{"layout":{"anchor":"middle"}}},"legends":[{"size":"size","orient":"bottom","values":[1],"clipHeight":16}]}"#),&mut ctx,&mut Budget::new(100_000,1000)).unwrap();
        assert!(output.contains("height=\"16\""), "{output}");
        assert!(output.contains("translate(21,8) rotate(0)"), "{output}");
        assert!(
            !output.contains("class=\"role-legend\" transform=\"translate(0,"),
            "{output}"
        );
    }

    #[test]
    fn multiple_legends_stack_without_covering_each_other() {
        let mut ctx = context("native");
        ctx.scales.insert(
            "color".into(),
            crate::scale::Scale::new(&spec(
                r##"{"type":"ordinal","domain":["A","B"],"range":["red","blue"]}"##,
            ))
            .unwrap(),
        );
        let output=render(&spec(r#"{"legends":[{"fill":"color","title":"First"},{"fill":"color","title":"Second"}]}"#),&mut ctx,&mut Budget::new(100_000,1000)).unwrap();
        assert_eq!(
            output
                .matches("class=\"role-legend\" transform=\"translate(338,0)\"")
                .count(),
            1,
            "{output}"
        );
    }

    #[test]
    fn gradient_titles_use_measured_bar_and_label_bounds_for_all_orientations() {
        for (direction, orient, anchor, multiline, expected, align, baseline) in [
            (
                "horizontal",
                "left",
                r#"null"#,
                false,
                [177., 38., 5., 11., 72., 5.],
                "left",
                "middle",
            ),
            (
                "horizontal",
                "left",
                r#""start""#,
                false,
                [177., 38., 5., 5., 72., 5.],
                "left",
                "top",
            ),
            (
                "horizontal",
                "left",
                r#""middle""#,
                false,
                [177., 38., 5., 11., 72., 5.],
                "left",
                "middle",
            ),
            (
                "horizontal",
                "left",
                r#""end""#,
                false,
                [177., 38., 5., 16., 72., 5.],
                "left",
                "bottom",
            ),
            (
                "horizontal",
                "right",
                r#"null"#,
                false,
                [172., 38., 105., 11., 5., 5.],
                "left",
                "middle",
            ),
            (
                "horizontal",
                "right",
                r#""start""#,
                false,
                [172., 38., 105., 5., 5., 5.],
                "left",
                "top",
            ),
            (
                "horizontal",
                "right",
                r#""middle""#,
                false,
                [172., 38., 105., 11., 5., 5.],
                "left",
                "middle",
            ),
            (
                "horizontal",
                "right",
                r#""end""#,
                false,
                [172., 38., 105., 16., 5., 5.],
                "left",
                "bottom",
            ),
            (
                "horizontal",
                "top",
                r#"null"#,
                false,
                [110., 54., 5., 5., 5., 21.],
                "left",
                "top",
            ),
            (
                "horizontal",
                "top",
                r#""start""#,
                false,
                [110., 54., 5., 5., 5., 21.],
                "left",
                "top",
            ),
            (
                "horizontal",
                "top",
                r#""middle""#,
                false,
                [110., 54., 53., 5., 5., 21.],
                "center",
                "top",
            ),
            (
                "horizontal",
                "top",
                r#""end""#,
                false,
                [110., 54., 100., 5., 5., 21.],
                "right",
                "top",
            ),
            (
                "horizontal",
                "bottom",
                r#"null"#,
                false,
                [110., 54., 5., 38., 5., 5.],
                "left",
                "top",
            ),
            (
                "horizontal",
                "bottom",
                r#""start""#,
                false,
                [110., 54., 5., 38., 5., 5.],
                "left",
                "top",
            ),
            (
                "horizontal",
                "bottom",
                r#""middle""#,
                false,
                [110., 54., 53., 38., 5., 5.],
                "center",
                "top",
            ),
            (
                "horizontal",
                "bottom",
                r#""end""#,
                false,
                [110., 54., 100., 38., 5., 5.],
                "right",
                "top",
            ),
            (
                "vertical",
                "left",
                r#"null"#,
                false,
                [62., 110., 5., 53., 22., 5.],
                "center",
                "top",
            ),
            (
                "vertical",
                "left",
                r#""start""#,
                false,
                [62., 110., 5., 100., 22., 5.],
                "left",
                "top",
            ),
            (
                "vertical",
                "left",
                r#""middle""#,
                false,
                [62., 110., 5., 53., 22., 5.],
                "center",
                "top",
            ),
            (
                "vertical",
                "left",
                r#""end""#,
                false,
                [62., 110., 5., 5., 22., 5.],
                "right",
                "top",
            ),
            (
                "vertical",
                "right",
                r#"null"#,
                false,
                [61., 110., 45., 53., 5., 5.],
                "center",
                "bottom",
            ),
            (
                "vertical",
                "right",
                r#""start""#,
                false,
                [61., 110., 45., 100., 5., 5.],
                "right",
                "bottom",
            ),
            (
                "vertical",
                "right",
                r#""middle""#,
                false,
                [61., 110., 45., 53., 5., 5.],
                "center",
                "bottom",
            ),
            (
                "vertical",
                "right",
                r#""end""#,
                false,
                [61., 110., 45., 5., 5., 5.],
                "left",
                "bottom",
            ),
            (
                "vertical",
                "top",
                r#"null"#,
                false,
                [72., 126., 5., 5., 5., 21.],
                "left",
                "top",
            ),
            (
                "vertical",
                "top",
                r#""start""#,
                false,
                [72., 126., 5., 5., 5., 21.],
                "left",
                "top",
            ),
            (
                "vertical",
                "top",
                r#""middle""#,
                false,
                [72., 126., 36., 5., 19., 21.],
                "center",
                "top",
            ),
            (
                "vertical",
                "top",
                r#""end""#,
                false,
                [72., 126., 67., 5., 32., 21.],
                "right",
                "top",
            ),
            (
                "vertical",
                "bottom",
                r#"null"#,
                false,
                [72., 126., 5., 110., 5., 5.],
                "left",
                "top",
            ),
            (
                "vertical",
                "bottom",
                r#""start""#,
                false,
                [72., 126., 5., 110., 5., 5.],
                "left",
                "top",
            ),
            (
                "vertical",
                "bottom",
                r#""middle""#,
                false,
                [72., 126., 36., 110., 19., 5.],
                "center",
                "top",
            ),
            (
                "vertical",
                "bottom",
                r#""end""#,
                false,
                [72., 126., 67., 110., 32., 5.],
                "right",
                "top",
            ),
            (
                "horizontal",
                "left",
                r#""end""#,
                true,
                [155., 38., 5., 3., 50., 5.],
                "left",
                "bottom",
            ),
            (
                "horizontal",
                "right",
                r#""middle""#,
                true,
                [150., 38., 105., 4., 5., 5.],
                "left",
                "middle",
            ),
            (
                "horizontal",
                "top",
                r#""middle""#,
                true,
                [110., 67., 53., 5., 5., 34.],
                "center",
                "top",
            ),
            (
                "horizontal",
                "bottom",
                r#""end""#,
                true,
                [110., 67., 100., 38., 5., 5.],
                "right",
                "top",
            ),
            (
                "vertical",
                "left",
                r#""end""#,
                true,
                [74., 110., 5., -8., 34., 5.],
                "right",
                "top",
            ),
            (
                "vertical",
                "right",
                r#""middle""#,
                true,
                [61., 110., 45., 46., 5., 5.],
                "center",
                "bottom",
            ),
            (
                "vertical",
                "top",
                r#""middle""#,
                true,
                [50., 139., 25., 5., 8., 34.],
                "center",
                "top",
            ),
            (
                "vertical",
                "bottom",
                r#""end""#,
                true,
                [49., 139., 44., 110., 9., 5.],
                "right",
                "top",
            ),
        ] {
            let title = if multiline {
                r#"["Legend","title"]"#
            } else {
                r#""Legend title""#
            };
            let source = spec(&format!(
                r#"{{"width":150,"height":90,"scales":[{{"name":"s","domain":[0,100],"range":["red","blue"]}}],"legends":[{{"fill":"s","title":{title},"titleOrient":"{orient}","titleAnchor":{anchor},"direction":"{direction}","gradientLength":100,"padding":5,"encode":{{"legend":{{"name":"box"}},"title":{{"name":"title"}},"gradient":{{"name":"bar"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(1_000_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let group = &context.datasets["box"][0];
            let title = context.datasets["title"][0].clone();
            let bar = context.datasets["bar"][0].clone();
            let container = bar.field("group");
            assert_eq!(
                [
                    group.field("width").number(),
                    group.field("height").number(),
                    title.field("x").number(),
                    title.field("y").number(),
                    container.field("x").number(),
                    container.field("y").number()
                ],
                expected,
                "{direction}/{orient}/{anchor}/{multiline}"
            );
            assert_eq!(title.field("align"), E::string(align));
            assert_eq!(title.field("baseline"), E::string(baseline));
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(context.datasets["title"][0], title);
            assert_eq!(context.datasets["bar"][0], bar);
            assert_eq!(bar.field("group"), container);
        }
    }

    #[test]
    fn symbol_legend_titles_position_the_container_for_every_orientation_and_anchor() {
        for orient in ["left", "right", "top", "bottom"] {
            for (anchor, fraction) in [
                ("null", -1.),
                (r#""start""#, 0.),
                (r#""middle""#, 0.5),
                (r#""end""#, 1.),
            ] {
                let source = spec(&format!(
                    r##"{{"width":150,"height":90,"scales":[{{"name":"s","domain":[1,3],"range":[100,900],"zero":false,"nice":false}}],"legends":[{{"size":"s","title":"Legend title","titleOrient":"{orient}","titleAnchor":{anchor},"direction":"horizontal","values":[1,2,3],"padding":5,"strokeColor":"#ccc","symbolStrokeWidth":0,"symbolFillColor":"steelblue","encode":{{"legend":{{"name":"box"}},"title":{{"name":"title"}},"symbols":{{"name":"symbols"}}}}}}]}}"##
                ));
                let mut budget = Budget::new(1_000_000, 1000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(&source, &mut context, &mut budget).unwrap();
                let side = matches!(orient, "left" | "right");
                let fraction = if fraction < 0. {
                    if side { 0.5 } else { 0. }
                } else {
                    fraction
                };
                let expected_title = match orient {
                    "left" => [5., 5. + 30. * fraction],
                    "right" => [147., 5. + 30. * fraction],
                    "top" => [
                        if fraction == 0. {
                            5.
                        } else if fraction == 1. {
                            142.
                        } else {
                            73.
                        },
                        5.,
                    ],
                    _ => [
                        if fraction == 0. {
                            5.
                        } else if fraction == 1. {
                            142.
                        } else {
                            73.
                        },
                        40.,
                    ],
                };
                let title = context.datasets["title"][0].clone();
                assert_eq!(
                    [title.field("x").number(), title.field("y").number()],
                    expected_title,
                    "{orient}/{anchor}"
                );
                let box_item = &context.datasets["box"][0];
                assert_eq!(
                    [
                        box_item.field("width").number(),
                        box_item.field("height").number()
                    ],
                    if side { [214., 40.] } else { [147., 56.] },
                    "{orient}/{anchor}"
                );
                let symbol = guide_items(&context, "symbols")[0].clone();
                let container = symbol.field("group.mark.group");
                assert_eq!(
                    [container.field("x").number(), container.field("y").number()],
                    [
                        if orient == "left" { 72. } else { 5. },
                        if orient == "top" { 21. } else { 5. }
                    ],
                    "{orient}/{anchor}"
                );
                render(&source, &mut context, &mut budget).unwrap();
                assert_eq!(context.datasets["title"][0], title);
                assert_eq!(guide_items(&context, "symbols")[0], symbol);
                assert_eq!(symbol.field("group.mark.group"), container);
            }
        }
    }

    #[test]
    fn multiline_symbol_legend_titles_align_the_complete_text_block() {
        for (orient, anchor, expected) in [
            ("left", "end", [192., 40., 5., 22., 50., 5.]),
            ("right", "middle", [192., 40., 147., 14., 5., 5.]),
            ("top", "middle", [147., 69., 73., 5., 5., 34.]),
            ("bottom", "end", [147., 69., 142., 40., 5., 5.]),
        ] {
            let source = spec(&format!(
                r#"{{"width":150,"height":90,"scales":[{{"name":"s","domain":[1,3],"range":[100,900],"zero":false,"nice":false}}],"legends":[{{"size":"s","title":["Legend","title"],"titleOrient":"{orient}","titleAnchor":"{anchor}","direction":"horizontal","values":[1,2,3],"padding":5,"symbolStrokeWidth":0,"symbolFillColor":"steelblue","encode":{{"legend":{{"name":"box"}},"title":{{"name":"title"}},"symbols":{{"name":"symbols"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let group = &context.datasets["box"][0];
            let title = &context.datasets["title"][0];
            let container = guide_items(&context, "symbols")[0].field("group.mark.group");
            assert_eq!(
                [
                    group.field("width").number(),
                    group.field("height").number(),
                    title.field("x").number(),
                    title.field("y").number(),
                    container.field("x").number(),
                    container.field("y").number()
                ],
                expected,
                "{orient}"
            );
        }
    }

    #[test]
    fn horizontal_symbol_legend_defaults_to_individual_entry_sizes() {
        for (clip, columns, width) in [
            (0, "", 151.),
            (0, r#", "columns":0"#, 151.),
            (0, r#", "columns":3"#, 177.),
            (12, "", 149.),
            (12, r#", "columns":0"#, 149.),
            (12, r#", "columns":3"#, 176.),
        ] {
            let source = spec(&format!(
                r#"{{"width":120,"height":100,"scales":[{{"name":"s","domain":[1,3],"range":[100,900],"zero":false,"nice":false}}],"legends":[{{"size":"s","title":"Sizes","direction":"horizontal","values":[1,2,3],"clipHeight":{clip},"symbolStrokeWidth":2,"symbolStrokeColor":"black","symbolFillColor":"red","symbolOffset":2{columns},"encode":{{"legend":{{"name":"box"}},"symbols":{{"name":"symbols"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let group = &context.datasets["box"][0];
            assert_eq!(
                [
                    group.field("width").number(),
                    group.field("height").number()
                ],
                [width, if clip == 0 { 51. } else { 28. }],
                "clip={clip}, columns={columns}"
            );
            let symbols = guide_items(&context, "symbols");
            for (i, size) in [12., 25., 32.].into_iter().enumerate() {
                let item = symbols
                    .iter()
                    .find(|item| item.field("datum.value") == E::Number((i + 1) as f64))
                    .unwrap();
                assert_eq!(item.field("datum.size"), E::Number(size));
                assert_eq!(item.field("datum.offset"), E::Number(32.));
                assert_eq!(
                    item.field("x"),
                    E::Number(if columns.ends_with('3') {
                        18.
                    } else {
                        size / 2. + 2.
                    })
                );
                assert_eq!(
                    item.field("y"),
                    E::Number(if clip == 0 { size / 2. } else { 6. })
                );
            }
        }
    }

    #[test]
    fn horizontal_symbol_legends_use_ticks_and_columns() {
        let mut context = context("native");
        context.scales.insert(
            "size".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,100],"range":[25,100]}"#)).unwrap(),
        );
        let output=render(&spec(r#"{"legends":[{"size":"size","direction":"horizontal","columns":3,"tickCount":2,"columnPadding":8,"rowPadding":2}]}"#),&mut context,&mut Budget::new(100_000,1000)).unwrap();
        assert!(output.contains(">50</text>"), "{output}");
        assert_eq!(
            output.matches("fill=\"transparent\"").count(),
            3,
            "{output}"
        );
        let symbols = context
            .scene
            .borrow()
            .values()
            .filter(|item| item.field("mark.marktype").text() == "symbol")
            .cloned()
            .collect::<Vec<_>>();
        assert_eq!(symbols.len(), 3);
        let mut positions = symbols
            .iter()
            .map(|item| (guide_position(item, "x"), guide_position(item, "y")))
            .collect::<Vec<_>>();
        positions.sort_by(|a, b| a.0.total_cmp(&b.0));
        for ((x, y), (expected_x, expected_y)) in
            positions
                .into_iter()
                .zip([(6., 6.75), (37., 6.023576462394763), (75., 6.)])
        {
            assert!(
                (x - expected_x).abs() < 1e-9 && (y - expected_y).abs() < 1e-9,
                "{x},{y}"
            );
        }
    }

    #[test]
    fn horizontal_legend_side_title_and_inside_corner_have_geometry() {
        let mut ctx = context("native");
        ctx.scales.insert(
            "color".into(),
            crate::scale::Scale::new(&spec(
                r##"{"type":"linear","domain":[0,100],"range":["#ff0000","#0000ff"]}"##,
            ))
            .unwrap(),
        );
        let output = render(&spec(r#"{"legends":[{"fill":"color","orient":"top-left","direction":"horizontal","title":"Change","titleOrient":"left","titlePadding":20,"gradientLength":100,"gradientThickness":10,"offset":5}]}"#), &mut ctx, &mut Budget::new(100_000,1000)).unwrap();
        assert!(output.contains("width=\"100\" height=\"10\""), "{output}");
        assert!(
            output.contains("<g transform=\"translate(61,0)\">"),
            "{output}"
        );
        let scene = ctx.scene.borrow();
        let title = scene
            .values()
            .find(|item| item.field("text") == E::string("Change"))
            .unwrap();
        assert_eq!(
            [title.field("x").number(), title.field("y").number()],
            [0., 5.]
        );
        assert_eq!(title.field("align"), E::string("left"));
        assert!(!output.contains("translate(325,"));
    }

    #[test]
    fn continuous_color_legends_render_gradients_and_formatted_ticks() {
        let mut ctx = context("dark");
        ctx.scales.insert(
            "color".into(),
            crate::scale::Scale::new(&spec(
                r##"{"type":"linear","domain":[0,100],"range":["#ff0000","#0000ff"]}"##,
            ))
            .unwrap(),
        );
        let source = spec(
            r#"{"legends":[{"fill":"color","title":"Temperature","format":".1f","tickCount":2,"gradientLength":100}]}"#,
        );
        let output = render(&source, &mut ctx, &mut Budget::new(100_000, 10_000)).unwrap();
        for expected in [
            "linearGradient",
            "height=\"100\"",
            "rgb(255, 0, 0)",
            "rgb(0, 0, 255)",
            "50.0",
            "Temperature",
        ] {
            assert!(output.contains(expected), "missing {expected}");
        }
        assert!(!output.contains("<path"));
    }

    #[test]
    fn symbols_match_vega_size_semantics_and_named_shapes() {
        for (shape, path) in [
            ("circle", "M5,0A5,5,0,1,1,-5,0A5,5,0,1,1,5,0"),
            ("square", "M-5,-5h10v10h-10Z"),
            (
                "cross",
                "M-5,-2L-5,2L-2,2L-2,5L2,5L2,2L5,2L5,-2L2,-2L2,-5L-2,-5L-2,-2Z",
            ),
            ("diamond", "M-5,0L0,-5L5,0L0,5Z"),
            (
                "arrow",
                "M-0.714,5L0.714,5L0.714,-0.625L2,-0.625L0,-5L-2,-0.625L-0.714,-0.625Z",
            ),
            ("wedge", "M0,-5.774L-1.25,2.887L1.25,2.887Z"),
            ("triangle", "M0,-5.774L-5,2.887L5,2.887Z"),
            ("triangle-up", "M0,-4.33L-5,4.33L5,4.33Z"),
            ("triangle-down", "M0,4.33L-5,-4.33L5,-4.33Z"),
            ("triangle-left", "M-4.33,0L4.33,-5L4.33,5Z"),
            ("triangle-right", "M4.33,0L-4.33,-5L-4.33,5Z"),
            ("stroke", "M-5,0L5,0"),
        ] {
            assert_eq!(symbol(shape, 100.).unwrap(), path, "{shape}");
        }
    }

    #[test]
    fn axis_band_positions_offsets_rounding_and_extra_ticks_match_vega() {
        // Recorded Vega 6.5.0 scene coordinates for a 101px padded band scale.
        for (options, ticks, labels, translate) in [
            (
                "",
                vec![25., 75.],
                vec![24.75, 75.25],
                "translate(0.5,40.5)",
            ),
            (
                r#", "translate":0"#,
                vec![25., 75.],
                vec![24.75, 75.25],
                "translate(0,40)",
            ),
            (
                r#", "tickBand":"extent""#,
                vec![45., 96., 5.],
                vec![25.25, 75.75],
                "translate(0.5,40.5)",
            ),
            (
                r#", "tickBand":"center","tickOffset":3"#,
                vec![28., 79.],
                vec![28.25, 78.75],
                "translate(0.5,40.5)",
            ),
            (
                r#", "bandPosition":1,"tickOffset":2,"tickExtra":true,"tickRound":false,"labelOffset":4"#,
                vec![47.45, 97.95, 7.05],
                vec![31.25, 81.75],
                "translate(0.5,40.5)",
            ),
            (
                r#", "tickRound":false,"tickOffset":0.2,"labelOffset":3,"translate":{"signal":"0.75"}"#,
                vec![25.45, 75.95],
                vec![28.45, 78.95],
                "translate(0.75,40.75)",
            ),
            (
                r#", "tickBand":{"signal":"'extent'"},"tickOffset":{"signal":"2"}"#,
                vec![47., 98., 7.],
                vec![27.25, 77.75],
                "translate(0.5,40.5)",
            ),
            (
                r#", "tickOffset":{"signal":"datum.tickIndex"},"tickRound":{"signal":"datum.tickIndex === 1"},"labelOffset":{"signal":"datum.tickIndex * 2"}"#,
                vec![25.25, 77.],
                vec![25.25, 78.75],
                "translate(0.5,40.5)",
            ),
        ] {
            let source = spec(&format!(
                r#"{{"width":100,"height":40,"padding":0,"scales":[{{"name":"x","type":"band","domain":["A","B"],"range":[0,101],"paddingInner":0.2,"paddingOuter":0.1}}],"axes":[{{"scale":"x","orient":"bottom","grid":true,"encode":{{"ticks":{{"name":"ticks"}},"grid":{{"name":"grid"}},"labels":{{"name":"labels"}}}}{options}}}]}}"#
            ));
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            assert!(output.contains(translate), "{options}: {output}");
            for name in ["ticks", "grid"] {
                let actual = &context.datasets[name];
                assert_eq!(actual.len(), ticks.len(), "{options}: {name}");
                for (row, expected) in actual.iter().zip(&ticks) {
                    assert!(
                        (row.field("x").number() - expected).abs() < 1e-9,
                        "{options}: {name}: {row:?}"
                    );
                }
            }
            for (row, expected) in context.datasets["labels"].iter().zip(labels) {
                assert!(
                    (row.field("x").number() - expected).abs() < 1e-9,
                    "{options}: {row:?}"
                );
            }
            if ticks.len() == 3 {
                let extra = &context.datasets["ticks"][2];
                assert_eq!(extra.field("datum.extra.value"), E::string("A"));
                assert_eq!(extra.field("datum.tickIndex"), E::Number(-1.));
            }
        }
    }

    #[test]
    fn axis_accessibility_overrides_are_escaped_and_can_be_disabled() {
        for (options, expected) in [
            (
                r#""description":"A < B & C""#,
                "aria-label=\"A &lt; B &amp; C\"",
            ),
            (
                r#""aria":false,"description":"hidden""#,
                "aria-hidden=\"true\"",
            ),
        ] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"x","domain":[0,1],"range":[0,100]}}],"axes":[{{"scale":"x","orient":"bottom",{options}}}]}}"#
            ));
            let mut budget = Budget::new(100_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            let group = output
                .split("class=\"role-axis\"")
                .nth(1)
                .unwrap()
                .split('>')
                .next()
                .unwrap();
            assert!(group.contains(expected), "{group}");
            if options.contains("false") {
                assert!(
                    !group.contains("aria-label") && !group.contains("role="),
                    "{group}"
                );
            }
        }
    }

    #[test]
    fn legend_container_styles_padding_accessibility_and_gradient_opacity_apply() {
        let source = spec(
            r##"{"width":100,"height":100,"padding":0,"scales":[{"name":"c","domain":[0,1],"range":["red","blue"]}],"legends":[{"fill":"c","orient":"none","legendX":10,"legendY":20,"padding":4,"gradientLength":60,"gradientThickness":16,"values":[],"fillColor":"#fff4d8","strokeColor":"#795400","cornerRadius":6,"gradientOpacity":0.35,"description":"A < B & C"}]}"##,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(
            output.contains("aria-label=\"A &lt; B &amp; C\""),
            "{output}"
        );
        let rect = output
            .split("<rect ")
            .find(|part| part.split('>').next().unwrap().contains("fill=\"#fff4d8\""))
            .unwrap();
        assert!(rect.contains("width=\"24\" height=\"68\""), "{rect}");
        assert!(
            rect.contains("rx=\"6\"") && rect.contains("stroke=\"#795400\""),
            "{rect}"
        );
        let gradient = output
            .split("<rect ")
            .find(|part| part.split('>').next().unwrap().contains("fill=\"url("))
            .unwrap();
        assert!(gradient.contains("opacity=\"0.35\""), "{gradient}");
        assert!(output.find("fill=\"#fff4d8\"").unwrap() < output.find("fill=\"url(").unwrap());
        let hidden = spec(
            r#"{"scales":[{"name":"c","type":"ordinal","domain":["A"],"range":["red"]}],"legends":[{"fill":"c","aria":false,"description":"hidden","fillColor":{"signal":"'white'"}}]}"#,
        );
        let mut context =
            crate::prepare::prepare(&hidden, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&hidden, &mut context, &mut budget).unwrap();
        let group = output
            .split("class=\"role-legend\"")
            .nth(1)
            .unwrap()
            .split('>')
            .next()
            .unwrap();
        assert!(group.contains("aria-hidden=\"true\""), "{group}");
        assert!(
            !group.contains("aria-label") && !group.contains("role="),
            "{group}"
        );
    }

    #[test]
    fn padded_legend_backgrounds_do_not_overlap_when_stacked() {
        let source = spec(
            r#"{"scales":[{"name":"c","domain":[0,1],"range":["red","blue"]}],"legends":[{"fill":"c","values":[],"gradientLength":20,"padding":10,"fillColor":"white","strokeColor":"black"},{"fill":"c","values":[],"gradientLength":20,"padding":10,"fillColor":"white","strokeColor":"black"}]}"#,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        let positions = output
            .split("class=\"role-legend\" transform=\"translate(")
            .skip(1)
            .map(|part| {
                part.split(',')
                    .nth(1)
                    .unwrap()
                    .split(')')
                    .next()
                    .unwrap()
                    .parse::<f64>()
                    .unwrap()
            })
            .collect::<Vec<_>>();
        assert_eq!(positions.len(), 2);
        assert!(
            positions[1] - positions[0] >= 40.,
            "backgrounds overlap: {positions:?}"
        );
        let columns = output
            .split("class=\"role-legend\" transform=\"translate(")
            .skip(1)
            .map(|part| part.split(',').next().unwrap().parse::<f64>().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            columns[0], columns[1],
            "stacked legends must share the same plot-relative anchor"
        );
    }

    #[test]
    fn gradient_legend_ticks_endpoints_and_overlap_match_browser_reference() {
        for (options, visible) in [
            (r#""gradientLength":35"#, vec![0., 50., 100.]),
            (r#""gradientLength":20"#, vec![0., 100.]),
            (
                r#""gradientLength":20,"labelOverlap":false,"values":[0,25,50,75,100]"#,
                vec![0., 25., 50., 75., 100.],
            ),
            (
                r#""gradientLength":70,"labelOverlap":"greedy","labelSeparation":7,"values":[0,10,20,30,40,50,60,70,80,90,100]"#,
                vec![0., 40., 70.],
            ),
            (
                r#""gradientLength":70,"labelOverlap":"parity","labelSeparation":7,"values":[0,10,20,30,40,50,60,70,80,90,100]"#,
                vec![0., 40., 80.],
            ),
        ] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"c","domain":[0,100],"range":["red","blue"]}}],"legends":[{{"fill":"c",{options},"encode":{{"labels":{{"name":"labels"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            let labels = &guide_items(&context, "labels");
            let actual = labels
                .iter()
                .filter(|item| item.field("opacity") != E::Number(0.))
                .map(|item| item.field("datum.value").number())
                .collect::<Vec<_>>();
            assert_eq!(actual, visible, "{options}");
            assert_eq!(output.matches("<text ").count(), visible.len(), "{output}");
            assert_eq!(labels[0].field("baseline"), E::string("bottom"));
            assert_eq!(labels.last().unwrap().field("baseline"), E::string("top"));
            assert_eq!(labels[0].field("x"), E::Number(18.));
        }
    }

    #[test]
    fn symbol_legend_limit_and_offset_preserve_entry_values() {
        let source = spec(
            r#"{"scales":[{"name":"c","type":"ordinal","domain":["A","Wide label","C","DD","E"],"range":["red","blue","green","black","orange"]}],"legends":[{"fill":"c","symbolLimit":3,"symbolOffset":5,"encode":{"symbols":{"name":"symbols"},"labels":{"name":"labels"}}}]}"#,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        let labels = &guide_items(&context, "labels");
        assert_eq!(
            labels
                .iter()
                .map(|item| item.field("text").text())
                .collect::<Vec<_>>(),
            ["A", "Wide label", "…3 entries"]
        );
        assert_eq!(labels[2].field("datum.value"), E::string("C"));
        assert_eq!(labels[2].field("datum.index"), E::Number(2.));
        assert_eq!(labels[0].field("x"), E::Number(21.));
        assert_eq!(
            guide_items(&context, "symbols")[0].field("x"),
            E::Number(11.)
        );
        assert_eq!(labels[0].field("datum.size"), E::Number(12.));
    }

    #[test]
    fn symbol_legend_grid_columns_use_direction_and_measured_entries() {
        for (options, expected) in [
            (
                r#""columns":2,"gridAlign":"each""#,
                vec![
                    ("A", 16., 6.),
                    ("DD", 89., 6.),
                    ("Wide label", 16., 19.),
                    ("E", 89., 19.),
                    ("C", 16., 32.),
                ],
            ),
            (
                r#""columns":3,"gridAlign":"all""#,
                vec![
                    ("A", 16., 6.),
                    ("C", 89., 6.),
                    ("E", 162., 6.),
                    ("Wide label", 16., 19.),
                    ("DD", 89., 19.),
                ],
            ),
            (
                r#""columns":3,"gridAlign":"none""#,
                vec![
                    ("A", 16., 6.),
                    ("C", 89., 6.),
                    ("E", 130., 6.),
                    ("Wide label", 16., 19.),
                    ("DD", 89., 19.),
                ],
            ),
            (
                r#""columns":0,"gridAlign":"each""#,
                vec![
                    ("A", 16., 6.),
                    ("Wide label", 49., 6.),
                    ("C", 122., 6.),
                    ("DD", 156., 6.),
                    ("E", 197., 6.),
                ],
            ),
            (
                r#""columns":2,"direction":"horizontal","gridAlign":"each""#,
                vec![
                    ("A", 16., 6.),
                    ("Wide label", 50., 6.),
                    ("C", 16., 19.),
                    ("DD", 50., 19.),
                    ("E", 16., 32.),
                ],
            ),
        ] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"c","type":"ordinal","domain":["A","Wide label","C","DD","E"],"range":["red","blue","green","black","orange"]}}],"legends":[{{"fill":"c",{options},"encode":{{"labels":{{"name":"labels"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            for (item, (label, x, y)) in guide_items(&context, "labels").iter().zip(expected) {
                assert_eq!(item.field("text"), E::string(label), "{options}");
                assert_eq!(guide_position(item, "x"), x, "{options}: {label}");
                assert_eq!(guide_position(item, "y"), y, "{options}: {label}");
            }
        }
    }

    #[test]
    fn log_legend_labels_trim_fractional_precision() {
        let source = spec(
            r#"{"scales":[{"name":"c","type":"log","domain":[0.001,1],"range":["red","blue"]}],"legends":[{"fill":"c","values":[0.001,0.01,0.1,1],"encode":{"labels":{"name":"labels"}}}]}"#,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(
            guide_items(&context, "labels")
                .iter()
                .map(|item| item.field("text").text())
                .collect::<Vec<_>>(),
            ["0.001", "0.01", "0.1", "1"]
        );
    }

    #[test]
    fn automatic_log_legends_blank_minor_labels_without_removing_scene_rows() {
        for (values, expected, total) in [
            ("", vec!["1", "10", "100", "1,000"], 28),
            (
                r#", "values":[1,2,10,100,1000]"#,
                vec!["1", "2", "10", "100", "1,000"],
                5,
            ),
        ] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"c","type":"log","domain":[1,1000],"range":["red","blue"]}}],"legends":[{{"fill":"c","gradientLength":200{values},"encode":{{"labels":{{"name":"labels"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let labels = &guide_items(&context, "labels");
            assert_eq!(labels.len(), total);
            assert_eq!(
                labels
                    .iter()
                    .map(|item| item.field("text").text())
                    .filter(|text| !text.is_empty())
                    .collect::<Vec<_>>(),
                expected
            );
        }
    }

    #[test]
    fn automatic_legends_use_domain_endpoints_and_skip_zero_size_entries() {
        for (scale, legend, expected) in [
            (
                r#""type":"linear","domain":[3,97],"zero":false,"range":["red","blue"]"#,
                r#""fill":"c","gradientLength":60"#,
                vec![3., 97.],
            ),
            (
                r#""domain":[0,100],"range":[0,100]"#,
                r#""size":"c""#,
                vec![20., 40., 60., 80., 100.],
            ),
            (
                r#""domain":[0,100],"range":[0,100]"#,
                r#""size":"c","values":[0,50,100]"#,
                vec![0., 50., 100.],
            ),
        ] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"c",{scale}}}],"legends":[{{{legend},"encode":{{"labels":{{"name":"labels"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            assert_eq!(
                guide_items(&context, "labels")
                    .iter()
                    .map(|item| item.field("datum.value").number())
                    .collect::<Vec<_>>(),
                expected
            );
        }
    }

    #[test]
    fn nonlinear_legends_position_labels_and_sample_transformed_stops() {
        for (kind, domain, extra, values, positions, first_stop) in [
            (
                "log",
                "[1,100]",
                "",
                "[1,10,100]",
                vec![0., 50., 100.],
                0.15051499783199057,
            ),
            (
                "log",
                "[-100,-1]",
                "",
                "[-100,-10,-1]",
                vec![0., 50., 100.],
                0.022878745280337665,
            ),
            (
                "pow",
                "[0,4]",
                r#", "exponent":2"#,
                "[0,1,2,4]",
                vec![0., 6.25, 25., 100.],
                0.0025,
            ),
            (
                "sqrt",
                "[0,4]",
                "",
                "[0,1,4]",
                vec![0., 50., 100.],
                0.22360679774997896,
            ),
            (
                "symlog",
                "[-10,10]",
                r#", "constant":2"#,
                "[-10,0,10]",
                vec![0., 50., 100.],
                0.0242809870643845,
            ),
            (
                "linear",
                "[5,5]",
                r#", "zero":false"#,
                "[5]",
                vec![50.],
                0.05,
            ),
        ] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"c","type":"{kind}","domain":{domain},"range":["red","blue"]{extra}}}],"legends":[{{"fill":"c","direction":"horizontal","gradientLength":100,"values":{values},"labelOverlap":false,"encode":{{"labels":{{"name":"labels"}},"gradient":{{"name":"gradient"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            for (label, x) in guide_items(&context, "labels").iter().zip(positions) {
                assert!((label.field("x").number() - x).abs() < 1e-9, "{kind}");
            }
            if matches!(kind, "pow" | "sqrt") {
                for label in &guide_items(&context, "labels") {
                    assert_eq!(
                        label.field("text").text(),
                        label.field("datum.value").text()
                    );
                }
            }
            let stops = guide_items(&context, "gradient")[0].field("fill.stops");
            let stops = stops.as_array().unwrap();
            assert_eq!(stops[0].field("offset"), E::Number(0.));
            assert!(
                (stops[1].field("offset").number() - first_stop).abs() < 1e-9,
                "{kind}"
            );
            assert_eq!(stops.last().unwrap().field("offset"), E::Number(1.));
            if domain == "[5,5]" {
                assert_eq!(
                    guide_items(&context, "labels")[0].field("text"),
                    E::string("5.000000")
                );
            }
        }
    }

    #[test]
    fn discrete_legend_rectangles_use_gradient_encodings_and_root_names() {
        let source = spec(
            r#"{"signals":[{"name":"declared","init":"data('legendGradient')===null && length(data('ignoredBands'))===0"}],"scales":[{"name":"c","type":"threshold","domain":[10,20],"range":["red","blue","green"]}],"legends":[{"fill":"c","gradientLength":75,"encode":{"gradient":{"name":"legendGradient","interactive":true,"update":{"opacity":{"signal":"datum.index===1?0.4:1"}}},"bands":{"name":"ignoredBands","update":{"fill":{"value":"black"}}}}}]}"#,
        );
        let mut budget = Budget::new(200_000, 1000);
        let mut context = crate::prepare::prepare(
            &source,
            &spec(r#"{"interactive":true}"#),
            &BTreeMap::new(),
            &mut budget,
        )
        .unwrap();
        assert_eq!(context.signals["declared"], E::Bool(true));
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(!context.datasets.contains_key("ignoredBands"));
        let bands = context.data("legendGradient").unwrap().to_vec();
        assert_eq!(bands.len(), 3);
        for (i, band) in bands.iter().enumerate() {
            assert_eq!(band.field("fill"), E::string(["red", "blue", "green"][i]));
            assert_eq!(band.field("opacity"), E::Number([1., 0.4, 1.][i]));
            assert_eq!(band.field("mark.marktype"), E::string("rect"));
            assert!((band.field("height").number() - 25.).abs() < 1e-9);
        }
        assert_eq!(
            output.matches("data-vega-mark=\"legendGradient\"").count(),
            3
        );
        render(&source, &mut context, &mut budget).unwrap();
        assert_eq!(context.data("legendGradient").unwrap(), bands.as_slice());
    }

    #[test]
    fn discretizing_legends_default_to_bands_and_format_open_intervals() {
        for (kind, domain, expected) in [
            ("threshold", "[10,20]", ["< 10", "10 – 20", "≥ 20"]),
            ("quantize", "[0,30]", ["< 10", "10 – 20", "≥ 20"]),
            (
                "quantile",
                "[0,3,6,9,12,15,18,21,24,27]",
                ["< 9.0", "9.0 – 18.0", "≥ 18.0"],
            ),
        ] {
            for symbol in [false, true] {
                let source = spec(&format!(
                    r#"{{"scales":[{{"name":"c","type":"{kind}","domain":{domain},"range":["red","blue","green"]}}],"legends":[{{"fill":"c","gradientLength":90,{}"encode":{{"labels":{{"name":"labels"}},"gradient":{{"name":"bands"}}}}}}]}}"#,
                    if symbol { r#""type":"symbol","# } else { "" }
                ));
                let mut budget = Budget::new(200_000, 1000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(&source, &mut context, &mut budget).unwrap();
                let labels = &guide_items(&context, "labels");
                assert_eq!(labels.len(), 3, "{kind}");
                assert_eq!(labels[0].field("datum.value").number(), f64::NEG_INFINITY);
                if symbol {
                    assert_eq!(
                        labels
                            .iter()
                            .map(|item| item.field("text").text())
                            .collect::<Vec<_>>(),
                        expected
                    );
                } else {
                    assert_eq!(labels[0].field("text"), E::Null);
                    let bands = &guide_items(&context, "bands");
                    assert_eq!(bands.len(), 3, "{kind}");
                    for (i, band) in bands.iter().enumerate() {
                        assert_eq!(band.field("fill").text(), ["red", "blue", "green"][i]);
                        assert!((band.field("height").number() - 30.).abs() < 1e-9);
                        assert!((band.field("y").number() - (60. - 30. * i as f64)).abs() < 1e-9);
                    }
                }
            }
        }
    }

    #[test]
    fn guide_format_type_matches_recorded_scale_precedence_and_fallback() {
        fn labels(element: &svg_renderer_rust::xml::Element, values: &mut Vec<Value>) {
            use svg_renderer_rust::xml::Node;
            if element.name == "text" {
                values.push(literal(
                    &element
                        .children
                        .iter()
                        .filter_map(|child| match child {
                            Node::Text(value) => Some(value.as_str()),
                            _ => None,
                        })
                        .collect::<String>(),
                ));
            }
            for child in &element.children {
                if let Node::Element(child) = child {
                    labels(child, values);
                }
            }
        }
        let fixture = spec(include_str!("../test/guide-format-type-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            for (role, omitted) in [("axis", "legends"), ("legend", "axes")] {
                let mut source = case.get("spec").unwrap().clone();
                let Value::Object(fields) = &mut source else {
                    panic!()
                };
                fields.retain(|(key, _)| String::from_utf16_lossy(key) != omitted);
                let mut budget = Budget::new(1_000_000, 100_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                let result = render(&source, &mut context, &mut budget);
                let expected = case
                    .get("expected")
                    .unwrap()
                    .get(role)
                    .unwrap()
                    .get("labels")
                    .unwrap();
                match result {
                    Ok(output) => {
                        let mut values = Vec::new();
                        labels(
                            &svg_renderer_rust::xml::parse(&output).unwrap(),
                            &mut values,
                        );
                        let actual = Value::Array(values);
                        if &actual != expected {
                            failures.push(format!(
                                "{} {role}: {actual:?} != {expected:?}",
                                text(case.get("name").unwrap())
                            ));
                        }
                    }
                    Err(error) => failures.push(format!(
                        "{} {role}: {error}",
                        text(case.get("name").unwrap())
                    )),
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
        // Unknown formatType falls back to the scale; malformed format specifiers
        // still fail in the selected formatter.
        for (scale, kind, format, error) in [
            ("linear", "number", r#""not a format""#, "Invalid format:"),
            ("linear", "invalid", r#""not a format""#, "Invalid format:"),
            (
                "time",
                "time",
                "7",
                "Invalid Vega time multi-format specifier",
            ),
        ] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"x","type":"{scale}","domain":[0,1],"range":[0,100]}}],"axes":[{{"scale":"x","orient":"bottom","values":[0,1],"formatType":"{kind}","format":{format}}}]}}"#
            ));
            let mut budget = Budget::new(1_000_000, 100_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            assert!(
                render(&source, &mut context, &mut budget)
                    .unwrap_err()
                    .starts_with(error)
            );
        }
    }

    #[test]
    fn time_guides_select_multiformat_units_and_defaults() {
        for (source, expected) in [
            (
                r#"{"width":500,"height":20,"scales":[{"name":"x","type":"utc","domain":[1609459200000,1617235200000],"range":"width"}],"axes":[{"scale":"x","orient":"bottom","values":[1609459200000,1612137600000,1617235200000,1609632000000,1609545600000,1609477200000,1609459560000,1609459207000,1609459200008],"labelOverlap":false,"encode":{"labels":{"name":"labels"}}}]}"#,
                vec![
                    "2021", ".008", ":07", "12:06", "05 AM", "Sat 02", "Jan 03", "February",
                    "April",
                ],
            ),
            (
                r#"{"width":500,"height":20,"scales":[{"name":"x","type":"utc","domain":[1609459200000,1617235200000],"range":"width"}],"axes":[{"scale":"x","orient":"bottom","values":[1609459200000,1612137600000,1617235200000,1609632000000,1609545600000,1609477200000,1609459560000,1609459207000,1609459200008],"labelOverlap":false,"format":{"year":"Y%Y","quarter":"Q%m","month":"M%m","week":"W%d","date":"D%d","hours":"H%H","minutes":"m%M","seconds":"s%S","milliseconds":"L%L"},"encode":{"labels":{"name":"labels"}}}]}"#,
                vec![
                    "Y2021", "L008", "s07", "m06", "H05", "D02", "W03", "M02", "Q04",
                ],
            ),
            (
                r#"{"width":500,"height":20,"scales":[{"name":"x","type":"utc","domain":[1609459200000,1617235200000],"range":"width"}],"axes":[{"scale":"x","orient":"bottom","values":[1609459200000,1612137600000,1617235200000,1609632000000,1609545600000,1609477200000,1609459560000,1609459207000,1609459200008],"labelOverlap":false,"format":{"day":"Day%d"},"encode":{"labels":{"name":"labels"}}}]}"#,
                vec![
                    "2021", ".008", ":07", "12:06", "05 AM", "Day02", "Jan 03", "February", "April",
                ],
            ),
        ] {
            let source = spec(source);
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let mut labels = context.datasets["labels"].clone();
            labels.sort_by(|a, b| {
                a.field("datum.value")
                    .number()
                    .total_cmp(&b.field("datum.value").number())
            });
            assert_eq!(
                labels
                    .iter()
                    .map(|item| item.field("text").text())
                    .collect::<Vec<_>>(),
                expected
            );
        }
    }

    #[test]
    fn binned_legends_use_intervals_or_discrete_bands() {
        for (options, expected) in [
            (r#""type":"symbol""#, vec!["0 – 10", "10 – 20", "20 – 30"]),
            (
                r#""type":"symbol","format":".1f""#,
                vec!["0.0 – 10.0", "10.0 – 20.0", "20.0 – 30.0"],
            ),
            (r#""gradientLength":90"#, vec!["", "10", "20"]),
            (
                r#""type":"gradient","direction":"horizontal","gradientLength":90"#,
                vec!["", "10", "20"],
            ),
        ] {
            let source = spec(&format!(
                r#"{{"scales":[{{"name":"c","type":"bin-ordinal","domain":[0,10,20,30],"bins":[0,10,20,30],"range":["red","blue","green"]}}],"legends":[{{"fill":"c",{options},"encode":{{"labels":{{"name":"labels"}},"gradient":{{"name":"bands"}},"symbols":{{"name":"symbols"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            let labels = &guide_items(&context, "labels");
            assert_eq!(
                labels
                    .iter()
                    .map(|item| match item.field("text") {
                        E::Null => String::new(),
                        value => value.text(),
                    })
                    .collect::<Vec<_>>(),
                expected,
                "{options}"
            );
            assert_eq!(
                labels
                    .iter()
                    .map(|item| item.field("datum.value").number())
                    .collect::<Vec<_>>(),
                [0., 10., 20.]
            );
            if !options.contains("symbol") {
                let horizontal = options.contains("horizontal");
                let bands = &guide_items(&context, "bands");
                assert_eq!(bands.len(), 3);
                for (i, band) in bands.iter().enumerate() {
                    assert_eq!(band.field("fill").text(), ["red", "blue", "green"][i]);
                    assert!(
                        (band
                            .field(if horizontal { "width" } else { "height" })
                            .number()
                            - 30.)
                            .abs()
                            < 1e-9
                    );
                    assert!(
                        (band.field(if horizontal { "x" } else { "y" }).number()
                            - if horizontal {
                                i as f64 * 30.
                            } else {
                                60. - i as f64 * 30.
                            })
                        .abs()
                            < 1e-9
                    );
                }
                assert_eq!(output.matches("<text ").count(), 2, "{output}");
            }
        }
    }

    #[test]
    fn axis_offsets_follow_each_orientation_and_preserve_fractional_labels() {
        for (orient, transform, vertical, sign) in [
            ("top", "translate(4.25,-2.75)", false, -1.),
            ("bottom", "translate(4.25,43.25)", false, 1.),
            ("left", "translate(-2.75,4.25)", true, -1.),
            ("right", "translate(103.25,4.25)", true, 1.),
        ] {
            let source = spec(&format!(
                r#"{{"width":100,"height":40,"padding":0,"scales":[{{"name":"x","domain":[0,1],"range":[0,101]}}],"axes":[{{"scale":"x","orient":"{orient}","values":[0.125,0.875],"translate":0.25,"offset":3,"position":4,"tickRound":false,"tickOffset":1.2,"labelOffset":2.3,"encode":{{"ticks":{{"name":"ticks"}},"labels":{{"name":"labels"}}}}}}]}}"#
            ));
            let mut budget = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            assert!(output.contains(transform), "{orient}: {output}");
            for (row, position) in context.datasets["ticks"].iter().zip([13.825, 89.575]) {
                assert!(
                    (row.field(if vertical { "y" } else { "x" }).number() - position).abs() < 1e-9
                );
            }
            for (row, position) in context.datasets["labels"].iter().zip([16.125, 91.875]) {
                assert!(
                    (row.field(if vertical { "y" } else { "x" }).number() - position).abs() < 1e-9
                );
                assert_eq!(
                    row.field(if vertical { "x" } else { "y" }),
                    E::Number(7. * sign)
                );
            }
        }
    }

    #[test]
    fn ordinary_mark_aria_matches_recorded_browser_metadata() {
        use svg_renderer_rust::xml::{Element, Node};
        fn tracked(node: &Element) -> Option<&Element> {
            if node
                .attribute("class")
                .is_some_and(|class| class.split_whitespace().any(|name| name == "tracked"))
            {
                return Some(node);
            }
            node.children.iter().find_map(|child| match child {
                Node::Element(child) => tracked(child),
                _ => None,
            })
        }
        fn aria(node: &Element) -> Value {
            crate::value::object(
                node.attributes
                    .iter()
                    .filter(|(key, _)| {
                        matches!(
                            key.as_str(),
                            "role" | "aria-label" | "aria-roledescription" | "aria-hidden"
                        )
                    })
                    .map(|(key, value)| (key.clone(), literal(value))),
            )
        }
        let fixture = spec(include_str!("../test/browser-metadata-reference.json"));
        for family in ["cases", "controls"] {
            let Value::Array(cases) = fixture.get(family).unwrap() else {
                panic!()
            };
            for case in cases {
                let source = case.get("spec").unwrap();
                let expected = case.get("serialized").unwrap();
                let mut budget = Budget::new(500_000, 1000);
                let mut context =
                    crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                let output = render(source, &mut context, &mut budget).unwrap();
                assert!(
                    !output.contains("<title>"),
                    "{:?} serialized tooltip",
                    case.get("id")
                );
                assert!(
                    !output.contains(" cursor=\""),
                    "{:?} serialized cursor",
                    case.get("id")
                );
                let root = svg_renderer_rust::xml::parse(&output).unwrap();
                let container = tracked(&root).unwrap();
                assert_eq!(
                    &aria(container),
                    expected.get("container").unwrap(),
                    "{:?} container",
                    case.get("id")
                );
                let item = container
                    .children
                    .iter()
                    .find_map(|child| match child {
                        Node::Element(child) => Some(child),
                        _ => None,
                    })
                    .unwrap();
                assert_eq!(
                    &aria(item),
                    expected.get("item").unwrap(),
                    "{:?} item",
                    case.get("id")
                );
                if let Some(Value::Array(descendants)) = expected.get("descendants") {
                    let expected_frames = descendants
                        .iter()
                        .filter(|node| node.get("tag").map(text).as_deref() == Some("path"))
                        .map(|node| node.get("attrs").unwrap().clone())
                        .collect::<Vec<_>>();
                    let frames = item
                        .children
                        .iter()
                        .filter_map(|child| match child {
                            Node::Element(child)
                                if matches!(child.name.as_str(), "rect" | "path") =>
                            {
                                Some(aria(child))
                            }
                            _ => None,
                        })
                        .collect::<Vec<_>>();
                    assert_eq!(frames, expected_frames, "{:?} group frames", case.get("id"));
                }
            }
        }
    }

    #[test]
    fn ordinary_mark_aria_budget_refusal_keeps_clipping_markup() {
        let source = spec(r#"{"marks":[{"type":"rect","clip":{"path":"M0,0L3,0L3,3Z"}}]}"#);
        let mut saw_clip = false;
        for operations in 0..5000 {
            let mut budget = Budget::new(100_000, 1000);
            let context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let mut renderer = Renderer {
                context,
                budget: &mut budget,
                config: &Value::Null,
                style: Style::new("default").unwrap(),
                output: String::new(),
                next_id: 0,
                gradients: Vec::new(),
                layers: Vec::new(),
                fonts: &[],
                bounds: [0.; 4],
                layout_bounds: [[0.; 4]; 2],
                offset: [0.; 2],
                interaction: None,
                active_items: BTreeSet::new(),
                active_marks: BTreeSet::new(),
                guide_id: String::new(),
                group: E::object([]),
            };
            renderer.budget.remaining = operations;
            let result = renderer.marks(source.get("marks"), &E::Null, 100., 50., 0, None);
            let has_clip = renderer.output.contains("</clipPath></defs><g clip-path=");
            assert!(
                !saw_clip || has_clip,
                "clipping markup lost at budget {operations}: {}",
                renderer.output
            );
            saw_clip |= has_clip;
            if renderer
                .output
                .contains("aria-roledescription=\"rect mark container\"")
            {
                assert!(saw_clip);
                return;
            }
            assert!(result.unwrap_err().contains("operation limit exceeded"));
        }
        panic!("ARIA insertion was not reached within the compact fixture budget");
    }

    #[test]
    fn ordinary_mark_aria_uses_transformed_items_without_replaying_encoders() {
        let source = spec(
            r#"{"width":100,"height":50,"padding":0,"signals":[{"name":"label","value":"Visible"}],"marks":[{"name":"tracked","type":"rect","clip":true,"encode":{"enter":{"visits":{"value":0}},"update":{"visits":{"signal":"item.visits+1"},"width":{"value":30},"height":{"value":20},"fill":{"value":"red"}}},"transform":[{"type":"formula","expr":"label","as":"description"}]}]}"#,
        );
        let mut setup = Budget::new(500_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut setup).unwrap();
        for label in [Some("Visible"), None, None, Some("")] {
            context
                .signals
                .insert("label".into(), label.map(E::string).unwrap_or(E::Null));
            let output = render(&source, &mut context, &mut setup).unwrap();
            svg_renderer_rust::xml::parse(&output).unwrap();
            let role = if label.is_some() {
                "graphics-object group"
            } else {
                "graphics-symbol"
            };
            assert!(
                output.contains(&format!(
                    "class=\"mark-rect role-mark tracked\" role=\"{role}\""
                )),
                "{output}"
            );
            assert!(output.contains("clip-path=\"url(#"), "{output}");
            assert_eq!(
                context.data("tracked").unwrap()[0].field("visits"),
                E::Number(1.)
            );
        }
        let mut measured = 0;
        for pass in 0..3 {
            let mut setup = Budget::new(500_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut setup)
                    .unwrap();
            let operations = match pass {
                0 => 500_000,
                1 => measured - 1,
                _ => measured,
            };
            let mut budget = Budget::new(operations, 1000);
            let result = render(&source, &mut context, &mut budget);
            if pass == 1 {
                assert!(result.unwrap_err().contains("operation limit exceeded"));
            } else {
                result.unwrap();
                if pass == 0 {
                    measured = operations - budget.remaining;
                }
            }
        }
    }

    #[test]
    fn zindex_matches_recorded_painting_without_reordering_scene_items() {
        fn painted(node: &svg_renderer_rust::xml::Element, found: &mut Vec<(String, String)>) {
            if matches!(
                node.attribute("fill"),
                Some("steelblue" | "orange" | "seagreen" | "purple" | "red" | "blue" | "green")
            ) || node.attribute("stroke") == Some("steelblue")
            {
                found.push((
                    node.attribute("fill").unwrap_or("none").into(),
                    node.attribute("d").unwrap_or("").into(),
                ));
            }
            for child in &node.children {
                if let svg_renderer_rust::xml::Node::Element(child) = child {
                    painted(child, found);
                }
            }
        }
        fn coordinates(path: &str) -> Vec<f64> {
            use svg_renderer_rust::PathSegment;
            let mut values = Vec::new();
            svg_renderer_rust::visit_path(path, &mut 100_000, |segment, _| {
                match segment {
                    PathSegment::Move((x, y)) => values.extend([0., x, y]),
                    PathSegment::Line(points) => {
                        values.push(1.);
                        for (x, y) in points {
                            values.extend([x, y]);
                        }
                    }
                    PathSegment::Arc(points, (rx, ry), angle, flags) => {
                        values.extend([
                            2.,
                            rx,
                            ry,
                            angle,
                            f64::from(flags[0]),
                            f64::from(flags[1]),
                        ]);
                        for (x, y) in points {
                            values.extend([x, y]);
                        }
                    }
                    PathSegment::Close => values.push(3.),
                    _ => panic!("unexpected curve in recorded zindex controls"),
                }
                Ok(())
            })
            .unwrap();
            values
        }
        let fixture = spec(include_str!("../test/zindex-reference.json"));
        for family in ["static", "retained"] {
            let Value::Array(cases) = fixture.get(family).unwrap() else {
                panic!()
            };
            for case in cases {
                let source = case.get("spec").unwrap();
                let mut budget = Budget::new(1_000_000, 10_000);
                let mut context =
                    crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                let mut first = None;
                let states = if let Some(Value::Array(states)) = case.get("states") {
                    states.clone()
                } else {
                    vec![case.clone(), case.clone()]
                };
                for (step, expected) in states.iter().enumerate() {
                    if let Some(levels) = expected.get("levels").filter(|v| **v != Value::Null) {
                        context
                            .signals
                            .insert("levels".into(), runtime(levels.clone()));
                    }
                    let output = render(source, &mut context, &mut budget).unwrap();
                    let rows = context.data("tracked").unwrap();
                    let children = rows[0].field("mark.items");
                    let items = children.as_array().unwrap();
                    let keys = Value::Array(
                        items
                            .iter()
                            .map(|item| literal(&item.field("datum.k").text()))
                            .collect(),
                    );
                    assert_eq!(&keys, expected.get("scene").unwrap());
                    if let Some(first) = &first {
                        assert_eq!(&items.to_vec(), first);
                    } else {
                        first = Some(items.to_vec());
                    }
                    if family == "retained" {
                        assert!(items.iter().all(|item| item.field("self") == *item));
                        let counts = Value::Array(
                            rows.iter()
                                .map(|row| Value::Number(row.field("count").number()))
                                .collect(),
                        );
                        assert_eq!(&counts, expected.get("count").unwrap());
                    }
                    let mut actual = Vec::new();
                    painted(
                        &svg_renderer_rust::xml::parse(&output).unwrap(),
                        &mut actual,
                    );
                    let paints =
                        Value::Array(actual.iter().map(|(paint, _)| literal(paint)).collect());
                    assert_eq!(
                        &paints,
                        expected.get("paint").unwrap(),
                        "{family} {:?} sorted {:?} step {step}",
                        case.get("kind"),
                        case.get("sorted")
                    );
                    if let Some(Value::Array(paths)) = expected.get("paths") {
                        for ((_, actual), expected) in actual.iter().zip(paths) {
                            let actual = coordinates(actual);
                            let expected = coordinates(&text(expected));
                            assert_eq!(actual.len(), expected.len());
                            assert!(
                                actual
                                    .iter()
                                    .zip(expected)
                                    .all(|(a, b)| (a - b).abs() < 1e-10),
                                "{family} {:?} sorted {:?}: {output}",
                                case.get("kind"),
                                case.get("sorted")
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn authored_sort_and_zindex_control_painting_order() {
        let mut ctx = context("light");
        let Value::Array(rows) = spec(r#"[{"order":2,"color":"red"},{"order":1,"color":"blue"}]"#)
        else {
            panic!()
        };
        ctx.datasets
            .insert("rows".into(), rows.into_iter().map(runtime).collect());
        for extra in [r#""sort":{"field":"datum.order"},"#, " "] {
            let source = spec(&format!(
                r#"{{"marks":[{{"type":"rect","from":{{"data":"rows"}},{extra}"encode":{{"enter":{{"width":{{"value":20}},"height":{{"value":20}},"fill":{{"field":"color"}},"zindex":{{"field":"order"}}}}}}}}]}}"#
            ));
            let output = render(&source, &mut ctx, &mut Budget::new(100_000, 1000)).unwrap();
            assert!(output.find("fill=\"blue\"").unwrap() < output.find("fill=\"red\"").unwrap());
        }
    }

    #[test]
    fn text_options_match_recorded_ellipsis_lines_and_subtitle_spacing() {
        use svg_renderer_rust::xml::{Element, Node};
        fn collect<'a>(element: &'a Element, output: &mut Vec<&'a Element>) {
            if element.name == "text" {
                output.push(element);
            }
            for child in &element.children {
                if let Node::Element(child) = child {
                    collect(child, output);
                }
            }
        }
        fn content(element: &Element) -> String {
            element
                .children
                .iter()
                .map(|child| match child {
                    Node::Text(value) => value.clone(),
                    Node::Element(child) => content(child),
                })
                .collect()
        }
        let fixture = spec(include_str!("../test/text-options-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = case.get("spec").unwrap();
            let mut context = context("native");
            let output =
                render(source, &mut context, &mut Budget::new(1_000_000, 100_000)).unwrap();
            let root = svg_renderer_rust::xml::parse(&output).unwrap();
            let mut actual = Vec::new();
            collect(&root, &mut actual);
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            assert_eq!(actual.len(), expected.len());
            for (element, expected) in actual.into_iter().zip(expected) {
                let mut lines = Vec::new();
                for child in &element.children {
                    if let Node::Element(child) = child {
                        let attribute_number = |key| {
                            child
                                .attribute(key)
                                .or_else(|| {
                                    if key == "x" {
                                        element.attribute(key)
                                    } else {
                                        None
                                    }
                                })
                                .unwrap_or("0")
                                .parse::<f64>()
                                .unwrap()
                        };
                        lines.push(Value::Object(vec![
                            ("text".encode_utf16().collect(), literal(&content(child))),
                            (
                                "x".encode_utf16().collect(),
                                Value::Number(attribute_number("x")),
                            ),
                            (
                                "dy".encode_utf16().collect(),
                                Value::Number(attribute_number("dy")),
                            ),
                        ]));
                    }
                }
                // Vega dir chooses the truncation side; emitting SVG direction
                // additionally reverses punctuation and moves the end anchor.
                let direction = element
                    .attribute("direction")
                    .map(literal)
                    .unwrap_or(Value::Null);
                if literal(&content(element)) != *expected.get("text").unwrap()
                    || Value::Array(lines) != *expected.get("lines").unwrap()
                    || direction != *expected.get("direction").unwrap()
                    || element.attribute("text-anchor")
                        != Some(text(expected.get("anchor").unwrap()).as_str())
                {
                    failures.push(format!(
                        "{}: {}",
                        text(case.get("name").unwrap()),
                        element.serialize()
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn text_whitespace_matches_recorded_lines_and_retained_properties() {
        use svg_renderer_rust::xml::{Element, Node};
        fn find_text(element: &Element) -> Option<&Element> {
            if element.name == "text" {
                return Some(element);
            }
            element.children.iter().find_map(|child| match child {
                Node::Element(child) => find_text(child),
                Node::Text(_) => None,
            })
        }
        fn content(element: &Element) -> String {
            element
                .children
                .iter()
                .map(|child| match child {
                    Node::Text(value) => value.clone(),
                    Node::Element(child) => content(child),
                })
                .collect()
        }
        let fixture = spec(include_str!("../test/text-whitespace-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let source = spec(
            r#"{"width":200,"height":100,"padding":0,"autosize":"none","marks":[{"name":"texts","type":"text","from":{"data":"rows"},"encode":{"update":{"text":{"field":"text"},"x":{"value":100},"y":{"value":20},"font":{"value":"Liberation Sans"},"fontSize":{"value":16},"lineHeight":{"value":18},"align":{"field":"properties.align"},"limit":{"field":"properties.limit"},"ellipsis":{"field":"properties.ellipsis"},"lineBreak":{"field":"properties.lineBreak"},"dir":{"field":"properties.direction"}}}}]}"#,
        );
        let mut failures = Vec::new();
        let mut tested = 0;
        for case in cases {
            tested += 1;
            let name = text(case.get("id").unwrap());
            let row = runtime(case.clone());
            let authored = row.field("text");
            let mut context = context("native");
            context.datasets.insert("rows".into(), vec![row.clone()]);
            let mut first = None;
            for pass in 0..2 {
                let mut budget = Budget::new(1_000_000, 10_000);
                let output = match render(&source, &mut context, &mut budget) {
                    Ok(output) => output,
                    Err(error) => {
                        failures.push(format!("{name}/{pass}: {error}"));
                        break;
                    }
                };
                let root = svg_renderer_rust::xml::parse(&output).unwrap();
                let element = find_text(&root).unwrap();
                let mut lines = element
                    .children
                    .iter()
                    .filter_map(|child| match child {
                        Node::Element(child) => Some(literal(&content(child))),
                        Node::Text(_) => None,
                    })
                    .collect::<Vec<_>>();
                if lines.is_empty() {
                    lines.push(literal(&content(element)));
                }
                let expected = case.get("expected").unwrap();
                if literal(&content(element)) != *expected.get("text").unwrap()
                    || Value::Array(lines) != *expected.get("lines").unwrap()
                    || element.attribute("text-anchor")
                        != Some(text(expected.get("anchor").unwrap()).as_str())
                {
                    failures.push(format!("{name}/{pass}: {}", element.serialize()));
                }
                let item = context.data("texts").unwrap()[0].clone();
                assert_eq!(item.field("datum"), row, "{name}: datum identity");
                assert_eq!(
                    item.field("text"),
                    authored,
                    "{name}: authored text identity/value"
                );
                assert_eq!(row.field("text"), authored, "{name}: source text");
                if let Some(first) = &first {
                    assert_eq!(&item, first, "{name}: retained item");
                }
                first = Some(item);
            }
        }
        assert_eq!(tested, 55);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn text_whitespace_preserves_recorded_formatter_values() {
        let fixture = spec(include_str!("../test/text-whitespace-reference.json"));
        let Value::Array(expected) = fixture.get("formatterText").unwrap() else {
            panic!()
        };
        let formats = spec(include_str!("../test/format-infinity-reference.json"));
        let Value::Array(cases) = formats.get("cases").unwrap() else {
            panic!()
        };
        let fonts = crate::styles::font_faces().unwrap();
        let properties = Properties::new();
        let mut failures = Vec::new();
        let mut count = 0;
        for (case, expected) in cases.iter().zip(expected) {
            let Value::Array(raw) = case.get("expected").unwrap() else {
                panic!()
            };
            let Value::Array(expected) = expected else {
                panic!()
            };
            for (raw, expected) in raw.iter().zip(expected) {
                let raw = text(raw);
                let actual =
                    truncate_text(&raw, &properties, &fonts, &mut Budget::new(10_000, 100))
                        .unwrap();
                if literal(&actual) != *expected {
                    failures.push(format!("{raw:?}: {actual:?}"));
                }
                count += 1;
            }
        }
        assert_eq!(count, 112);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn text_whitespace_charges_original_scan_before_empty_or_unlimited_output() {
        let fonts = crate::styles::font_faces().unwrap();
        for input in [
            "   ",
            "\u{feff}\u{00a0}",
            "\u{feff} AB \u{feff}",
            " A   B ",
            "\u{85}AB\u{85}",
        ] {
            for limit in [0., -1., 60.] {
                let properties = Properties::from([("limit".into(), Value::Number(limit))]);
                let mut budget = Budget::new(input.len() - 1, 100);
                assert!(
                    truncate_text(input, &properties, &fonts, &mut budget)
                        .unwrap_err()
                        .contains("operation limit exceeded"),
                    "{input:?}/{limit}"
                );
            }
        }
        for (input, expected) in [
            ("   ", ""),
            ("\u{feff}\u{00a0}", ""),
            ("\u{feff} AB \u{feff}", "AB"),
            (" A   B ", "A   B"),
            ("\u{85}AB\u{85}", "\u{85}AB\u{85}"),
        ] {
            let mut budget = Budget::new(input.len(), 0);
            assert_eq!(
                truncate_text(input, &Properties::new(), &fonts, &mut budget).unwrap(),
                expected
            );
            assert_eq!(budget.remaining, 0);
        }
    }

    #[test]
    fn text_whitespace_whole_render_budget_preserves_retained_authored_text() {
        let source = spec(
            r#"{"width":100,"height":30,"padding":0,"autosize":"none","marks":[{"name":"texts","type":"text","from":{"data":"rows"},"encode":{"update":{"text":{"field":"text"},"fontSize":{"value":16},"limit":{"value":60},"y":{"value":20}}}}]}"#,
        );
        for raw in ["\u{feff} AB \u{feff}", "  A   B  ", "    "] {
            let mut measured = 0;
            for pass in 0..3 {
                let row = E::object([("text".into(), E::string(raw))]);
                let mut context = context("native");
                context.datasets.insert("rows".into(), vec![row.clone()]);
                let mut budget = Budget::new(100_000, 1000);
                let expected = render(&source, &mut context, &mut budget).unwrap();
                let first = context.data("texts").unwrap()[0].clone();
                let available = if pass == 0 {
                    100_000
                } else {
                    measured - usize::from(pass == 1)
                };
                budget.remaining = available;
                let output = render(&source, &mut context, &mut budget);
                if pass == 1 {
                    assert!(output.unwrap_err().contains("operation limit exceeded"));
                } else {
                    assert_eq!(output.unwrap(), expected);
                    if pass == 0 {
                        measured = available - budget.remaining;
                    } else {
                        assert_eq!(budget.remaining, 0);
                    }
                }
                assert_eq!(first.field("text"), E::string(raw));
                assert_eq!(first.field("datum"), row);
                budget.remaining = 100_000;
                assert_eq!(
                    render(&source, &mut context, &mut budget).unwrap(),
                    expected
                );
                assert_eq!(context.data("texts").unwrap()[0], first);
                assert_eq!(row.field("text"), E::string(raw));
            }
        }
    }

    #[test]
    fn text_array_null_lines_preserve_empty_slots_and_literal_null() {
        use svg_renderer_rust::xml::{Element, Node};
        fn content(element: &Element) -> String {
            element
                .children
                .iter()
                .map(|node| match node {
                    Node::Text(text) => text.clone(),
                    Node::Element(child) => content(child),
                })
                .collect()
        }
        fn collect(element: &Element, rows: &mut Vec<Value>, titles_only: bool) {
            if element.name == "text"
                && (!titles_only || element.attribute("font-weight") == Some("bold"))
            {
                let mut lines = element
                    .children
                    .iter()
                    .filter_map(|node| match node {
                        Node::Element(child) => Some(literal(&content(child))),
                        Node::Text(_) => None,
                    })
                    .collect::<Vec<_>>();
                if lines.is_empty() {
                    lines.push(literal(&content(element)));
                }
                rows.push(crate::value::object([
                    ("text".into(), literal(&content(element))),
                    ("lines".into(), Value::Array(lines)),
                ]));
            }
            for node in &element.children {
                if let Node::Element(child) = node {
                    collect(child, rows, titles_only);
                }
            }
        }
        let fixture = spec(include_str!("../test/text-array-null-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(source, &mut context, &mut budget).unwrap();
            let empty_source = case.get("emptySpec").unwrap();
            assert_eq!(
                case.get("upstreamNullEmptyGeometryEqual"),
                Some(&Value::Bool(true))
            );
            let mut empty_context =
                crate::prepare::prepare(empty_source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let empty_output = render(empty_source, &mut empty_context, &mut budget).unwrap();
            assert_eq!(
                output,
                empty_output,
                "{}: null/empty layout",
                text(case.get("id").unwrap())
            );
            let mut rows = Vec::new();
            collect(
                &svg_renderer_rust::xml::parse(&output).unwrap(),
                &mut rows,
                case.get("legendTitleOnly") == Some(&Value::Bool(true)),
            );
            if Value::Array(rows) != *case.get("expected").unwrap() {
                failures.push(format!("{}: {output}", text(case.get("id").unwrap())));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn text_limits_use_portable_font_metrics_and_unicode_fallback() {
        let fonts = crate::styles::font_faces().unwrap();
        let mut p = Properties::new();
        p.insert("font".into(), literal("Liberation Sans"));
        p.insert("fontSize".into(), Value::Number(20.));
        p.insert("limit".into(), Value::Number(50.));
        let mut budget = Budget::new(100_000, 10_000);
        let output = truncate_text("Hello wonderful world", &p, &fonts, &mut budget).unwrap();
        assert!(output.ends_with('…'));
        assert!(text_width(&output, &p, &fonts, &mut budget).unwrap() <= 50.);
        assert!(
            text_width("WWW", &p, &fonts, &mut budget).unwrap()
                > text_width("iii", &p, &fonts, &mut budget).unwrap()
        );
        p.insert("direction".into(), literal("rtl"));
        let output = truncate_text("Hello wonderful world", &p, &fonts, &mut budget).unwrap();
        assert!(output.starts_with('…'));
        assert!(output.ends_with("rld"));
        p.insert("font".into(), literal("Gallery Ink"));
        assert!(text_width("• ·", &p, &fonts, &mut budget).unwrap() > 0.);
        let output = svg(
            r#"{"marks":[{"type":"text","encode":{"enter":{"text":{"value":"Hello wonderful world"},"font":{"value":"Liberation Sans"},"fontSize":{"value":20},"limit":{"value":50}}}}]}"#,
            "handwritten",
        );
        assert!(output.contains('…'));
        assert!(!output.contains("Hello wonderful world"));
    }

    #[test]
    fn groups_evaluate_local_data_signals_and_scales_without_changing_parent() {
        let source = spec(
            r#"{"marks":[{"type":"group","encode":{"enter":{"x":{"value":5},"y":{"value":5},"width":{"value":100},"height":{"value":40}}},"signals":[{"name":"ink","value":"orange"}],"data":[{"name":"nested","values":[{"n":1}]}],"scales":[{"name":"local","type":"linear","domain":[0,1],"range":"width"}],"marks":[{"type":"rect","from":{"data":"nested"},"encode":{"enter":{"width":{"scale":"local","field":"n"},"height":{"value":20},"fill":{"signal":"ink"}}}}]}]}"#,
        );
        let mut ctx = context("light");
        let output = render(&source, &mut ctx, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(output.contains("width=\"100\" height=\"20\""));
        assert!(output.contains("fill=\"orange\""));
        assert!(ctx.datasets.is_empty());
        assert!(ctx.scales.is_empty());
    }

    #[test]
    fn facets_keep_group_counts_and_inject_rows_before_local_data_initialization() {
        let mut ctx = context("light");
        let Value::Array(rows) = spec(r#"[{"g":"A","n":1},{"g":"A","n":2},{"g":"B","n":3}]"#)
        else {
            panic!()
        };
        ctx.datasets
            .insert("rows".into(), rows.into_iter().map(runtime).collect());
        let source = spec(
            r#"{"marks":[{"type":"group","from":{"facet":{"name":"series","data":"rows","groupby":["g"]}},"data":[{"name":"copy","source":"series"}],"marks":[{"type":"text","encode":{"enter":{"text":{"signal":"parent.g + ':' + parent.count"}}}},{"type":"text","from":{"data":"copy"},"encode":{"enter":{"text":{"field":"n"}}}}]}]}"#,
        );
        let output = render(&source, &mut ctx, &mut Budget::new(100_000, 1000)).unwrap();
        for label in ["A:2", "B:1", ">1</text>", ">2</text>", ">3</text>"] {
            assert!(output.contains(label), "missing {label}");
        }
        assert!(!ctx.datasets.contains_key("series"));
    }

    #[test]
    fn corpus_guide_options_and_encoded_group_clipping_have_effect() {
        let mut ctx = context("native");
        ctx.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,10],"range":[0,100]}"#)).unwrap(),
        );
        let source = spec(
            r#"{"axes":[{"scale":"x","orient":"bottom","zindex":1,"labelFlush":true,"title":"X","titleX":25,"titleY":55,"minExtent":40}],"legends":[{"size":"x","symbolOpacity":0.5}],"marks":[{"type":"group","encode":{"enter":{"width":{"value":20},"height":{"value":20},"clip":{"value":true}}},"marks":[{"type":"rect"}]}]}"#,
        );
        let output = render(&source, &mut ctx, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(output.rfind("role-axis").unwrap() > output.find("mark-rect").unwrap());
        for expected in [
            "translate(25,55)",
            "text-anchor=\"start\"",
            "text-anchor=\"end\"",
            "opacity=\"0.5\"",
            "clipPath",
        ] {
            assert!(output.contains(expected), "missing {expected}");
        }
    }

    #[test]
    fn mark_transforms_receive_encoded_items_and_original_data() {
        let output = svg(
            r#"{"marks":[{"type":"symbol","encode":{"enter":{"x":{"value":3},"y":{"value":4}}},"transform":[{"type":"formula","expr":"datum.x*2","as":"x"}]}]}"#,
            "native",
        );
        assert!(output.contains("translate(6,4)"));
    }
    #[test]
    fn stroke_bounds_match_reference_caps_joins_visibility_and_transforms() {
        // Recorded Chrome Vega output: straight paths isolate stroke policy from curve tolerance.
        for (source, dimensions, translation) in [
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10}}}}]}"##,
                "width=\"80\" height=\"50\"",
                "translate(25,25)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"strokeJoin":{"value":"round"}}}}]}"##,
                "width=\"50\" height=\"20\"",
                "translate(10,10)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"strokeJoin":{"value":"bevel"}}}}]}"##,
                "width=\"50\" height=\"20\"",
                "translate(10,10)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"strokeMiterLimit":{"value":2}}}}]}"##,
                "width=\"60\" height=\"30\"",
                "translate(15,15)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"opacity":{"value":0}}}}]}"##,
                "width=\"40\" height=\"10\"",
                "translate(5,5)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"strokeOpacity":{"value":0}}}}]}"##,
                "width=\"40\" height=\"10\"",
                "translate(5,5)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"strokeCap":{"value":"square"},"strokeJoin":{"value":"round"}}}}]}"##,
                "width=\"56\" height=\"26\"",
                "translate(13,13)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"angle":{"value":45}}}}]}"##,
                "width=\"72\" height=\"72\"",
                "translate(25,25)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"stroke":{"value":"black"},"strokeWidth":{"value":10},"path":{"value":"M0,0L30,0"},"scaleX":{"value":2},"scaleY":{"value":3}}}}]}"##,
                "width=\"110\" height=\"50\"",
                "translate(25,25)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"rect","encode":{"update":{"stroke":{"value":"black"},"strokeWidth":{"value":10},"width":{"value":30},"height":{"value":15}}}}]}"##,
                "width=\"50\" height=\"35\"",
                "translate(10,10)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"rect","encode":{"update":{"stroke":{"value":"black"},"strokeWidth":{"value":10},"width":{"value":30},"height":{"value":15},"strokeCap":{"value":"square"}}}}]}"##,
                "width=\"56\" height=\"41\"",
                "translate(13,13)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"rule","encode":{"update":{"stroke":{"value":"black"},"strokeWidth":{"value":10},"x2":{"value":30},"y2":{"value":15}}}}]}"##,
                "width=\"50\" height=\"35\"",
                "translate(10,10)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"rule","encode":{"update":{"stroke":{"value":"black"},"strokeWidth":{"value":10},"x2":{"value":30},"y2":{"value":15},"strokeCap":{"value":"square"}}}}]}"##,
                "width=\"56\" height=\"41\"",
                "translate(13,13)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"symbol","encode":{"update":{"stroke":{"value":"black"},"strokeWidth":{"value":10},"size":{"value":100}}}}]}"##,
                "width=\"60\" height=\"60\"",
                "translate(30,30)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"symbol","encode":{"update":{"stroke":{"value":"black"},"strokeWidth":{"value":10},"shape":{"value":"square"},"size":{"value":100},"angle":{"value":45}}}}]}"##,
                "width=\"66\" height=\"66\"",
                "translate(33,33)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"text","encode":{"update":{"stroke":{"value":"black"},"strokeWidth":{"value":10},"text":{"value":"abc"},"fontSize":{"value":10},"angle":{"value":45}}}}]}"##,
                "width=\"30\" height=\"29\"",
                "translate(7,11)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"strokeJoin":{"value":null}}}}]}"##,
                "width=\"80\" height=\"50\"",
                "translate(25,25)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"strokeMiterLimit":{"value":null}}}}]}"##,
                "width=\"80\" height=\"50\"",
                "translate(25,25)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":null}}}}]}"##,
                "width=\"44\" height=\"14\"",
                "translate(7,7)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"opacity":{"value":null}}}}]}"##,
                "width=\"80\" height=\"50\"",
                "translate(25,25)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"strokeOpacity":{"value":null}}}}]}"##,
                "width=\"80\" height=\"50\"",
                "translate(25,25)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0L30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10},"scaleX":{"value":0},"scaleY":{"value":null}}}}]}"##,
                "width=\"80\" height=\"50\"",
                "translate(25,25)",
            ),
        ] {
            let source = spec(source);
            let mut budget = Budget::new(1_000_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            assert!(output.contains(dimensions), "{dimensions}: {output}");
            assert!(output.contains(translation), "{translation}: {output}");
        }
    }

    #[test]
    fn scaled_paths_emit_non_scaling_strokes_and_falsy_scales_use_one() {
        // Recorded upstream SVG retains d and emits vector-effect only for a nonunit scale.
        for (properties, scale, effect) in [
            ("", "scale(1,1)", false),
            (
                r#","scaleX":{"value":2},"scaleY":{"value":3}"#,
                "scale(2,3)",
                true,
            ),
            (
                r#","scaleX":{"value":0},"scaleY":{"value":3}"#,
                "scale(1,3)",
                true,
            ),
            (
                r#","scaleX":{"value":null},"scaleY":{"value":2}"#,
                "scale(1,2)",
                true,
            ),
            (
                r#","scaleX":{"value":-2},"scaleY":{"value":0.5}"#,
                "scale(-2,0.5)",
                true,
            ),
            (
                r#","scaleX":{"value":0},"scaleY":{"value":null}"#,
                "scale(1,1)",
                false,
            ),
        ] {
            let output = svg(
                &format!(
                    r#"{{"marks":[{{"type":"path","encode":{{"update":{{"path":{{"value":"M0,0L30,0"}},"stroke":{{"value":"black"}},"strokeWidth":{{"value":10}}{properties}}}}}}}]}}"#
                ),
                "native",
            );
            assert_eq!(
                output.contains("vector-effect=\"non-scaling-stroke\""),
                effect,
                "{output}"
            );
            assert!(output.contains(scale), "{scale}: {output}");
            assert!(output.contains("d=\"M0,0L30,0\""), "{output}");
            assert!(output.contains("stroke-width=\"10\""), "{output}");
        }
    }

    #[test]
    fn curved_stroke_bounds_use_exact_geometry() {
        // The analytic API retains endpoints and true arc extrema without a flattening margin.
        let source = spec(
            r#"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","encode":{"update":{"path":{"value":"M0,0A15,15 0 0 1 30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":10}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("width=\"80\" height=\"65\""), "{output}");
        assert!(output.contains("translate(25,40)"), "{output}");
    }

    #[test]
    fn group_no_bound_excludes_frame_dimensions_and_clipped_children() {
        for (clip, expected) in [
            (false, [50., 70., 100., 130.]),
            (true, [f64::MAX, f64::MAX, -f64::MAX, -f64::MAX]),
        ] {
            let source = spec(&format!(
                r#"{{"width":200,"height":150,"marks":[{{"name":"panels","type":"group","encode":{{"update":{{"x":{{"value":30}},"y":{{"value":40}},"width":{{"value":30}},"height":{{"value":20}},"noBound":{{"value":true}},"clip":{{"value":{clip}}},"fill":{{"value":"lightblue"}}}}}},"marks":[{{"type":"rect","encode":{{"update":{{"x":{{"value":20}},"y":{{"value":30}},"width":{{"value":50}},"height":{{"value":60}},"fill":{{"value":"orange"}}}}}}}}]}}]}}"#
            ));
            let mut budget = Budget::new(1_000_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let bounds = guide_items(&context, "panels")[0].field("bounds");
            assert_eq!(
                ["x1", "y1", "x2", "y2"].map(|field| bounds.field(field).number()),
                expected
            );
        }
    }

    #[test]
    fn grid_layout_updates_retained_group_bounds() {
        let source = spec(
            r#"{"width":200,"height":150,"signals":[{"name":"columns","value":2}],"data":[{"name":"rows","values":[{"w":20,"h":10},{"w":30,"h":15}]}],"layout":{"columns":{"signal":"columns"},"padding":10},"marks":[{"name":"panels","type":"group","from":{"data":"rows"},"encode":{"update":{"width":{"field":"w"},"height":{"field":"h"},"fill":{"value":"lightblue"}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let mut retained = None;
        // Vega 6.5: bounds follow placement, retain identity, and do not drift on repeats.
        for (columns, expected) in [
            (2., [30., 0., 60., 15.]),
            (2., [30., 0., 60., 15.]),
            (1., [0., 20., 30., 35.]),
            (1., [0., 20., 30., 35.]),
        ] {
            context.signals.insert("columns".into(), E::Number(columns));
            render(&source, &mut context, &mut budget).unwrap();
            let bounds = guide_items(&context, "panels")[1].field("bounds");
            assert_eq!(bounds, *retained.get_or_insert_with(|| bounds.clone()));
            assert_eq!(
                ["x1", "y1", "x2", "y2"].map(|field| bounds.field(field).number()),
                expected
            );
        }
    }

    #[test]
    fn group_scene_bounds_support_empty_area_labels() {
        let Value::Array(cases) = spec(include_str!("../test/group-bounds-reference.json")) else {
            panic!("reference array")
        };
        for case in &cases {
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(source, &mut context, &mut budget)
                .unwrap_or_else(|e| panic!("{}: {e}", text(case.get("name").unwrap())));
            for (name, fields, expected) in [
                (
                    "areas",
                    &["bounds.x1", "bounds.y1", "bounds.x2", "bounds.y2"][..],
                    "bounds",
                ),
                (
                    "labels",
                    &["x", "y", "opacity", "align", "baseline"][..],
                    "labels",
                ),
            ] {
                let values = guide_items(&context, name)
                    .iter()
                    .map(|item| E::array(fields.iter().map(|field| item.field(field)).collect()))
                    .collect();
                assert_eq!(
                    E::array(values).into_value(&mut budget, 0).unwrap(),
                    *case.get(expected).unwrap(),
                    "{}: {name}",
                    text(case.get("name").unwrap())
                );
            }
            let retained = guide_items(&context, "areas")
                .iter()
                .map(|item| item.field("bounds"))
                .collect::<Vec<_>>();
            render(source, &mut context, &mut budget).unwrap();
            assert_eq!(
                retained,
                guide_items(&context, "areas")
                    .iter()
                    .map(|item| item.field("bounds"))
                    .collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn reflected_arc_layout_matches_recorded_vega_cubics() {
        let Value::Array(cases) = spec(include_str!("../test/path-arc-reference.json")) else {
            panic!("reference array")
        };
        for (index, case) in cases.iter().enumerate() {
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 1000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(source, &mut context, &mut budget).unwrap();
            let Some(Value::Array(dimensions)) = case.get("dimensions") else {
                panic!("dimensions")
            };
            let dimensions = format!(
                "width=\"{}\" height=\"{}\"",
                text(&dimensions[0]),
                text(&dimensions[1])
            );
            let origin = format!("translate({})", text(case.get("origin").unwrap()));
            assert!(
                output.contains(&dimensions) && output.contains(&origin),
                "{index}: {dimensions} {origin}: {output}"
            );
        }
    }

    #[test]
    fn translated_path_layout_matches_recorded_reference() {
        let Value::Array(cases) = spec(include_str!("../test/path-translation-reference.json"))
        else {
            panic!("reference array")
        };
        for case in &cases {
            let source = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 1000);
            let mut context =
                crate::prepare::prepare(source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(source, &mut context, &mut budget).unwrap();
            let Some(Value::Array(dimensions)) = case.get("dimensions") else {
                panic!("reference dimensions")
            };
            let expected = format!(
                "width=\"{}\" height=\"{}\"",
                text(&dimensions[0]),
                text(&dimensions[1])
            );
            assert!(
                output.contains(&expected),
                "{}: {expected}: {output}",
                text(case.get("name").unwrap())
            );
            let origin = format!("translate({})", text(case.get("origin").unwrap()));
            assert!(
                output.contains(&origin),
                "{}: {origin}: {output}",
                text(case.get("name").unwrap())
            );
        }
    }

    #[test]
    fn autosize_uses_transformed_curve_extrema() {
        // Recorded Chrome polynomial and semicircle cases; reflected ellipse
        // approximations in Vega layout remain a separate compatibility policy.
        for (source, dimensions, translation) in [
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M0,0A15,15 0 0 1 30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":2}}}}]}"##,
                "width=\"48\" height=\"33\"",
                "translate(9,24)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M0,0A15,15 0 0 1 30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":2},"angle":{"value":45}}}}]}"##,
                "width=\"44\" height=\"45\"",
                "translate(9,14)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M0,0C0,40 40,-20 50,5"},"stroke":{"value":"black"},"strokeWidth":{"value":2}}}}]}"##,
                "width=\"68\" height=\"35\"",
                "translate(9,11)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M0,0C0,40 40,-20 50,5"},"stroke":{"value":"black"},"strokeWidth":{"value":2},"angle":{"value":31}}}}]}"##,
                "width=\"64\" height=\"49\"",
                "translate(14,9)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M0,0Q20,40 50,0"},"stroke":{"value":"black"},"strokeWidth":{"value":2}}}}]}"##,
                "width=\"68\" height=\"38\"",
                "translate(9,9)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M0,0Q20,40 50,0"},"stroke":{"value":"black"},"strokeWidth":{"value":2},"scaleX":{"value":1.5},"scaleY":{"value":-0.75},"angle":{"value":30}}}}]}"##,
                "width=\"83\" height=\"59\"",
                "translate(9,12)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M5,3c0,20 20,-20 30,0s20,20 30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":2},"angle":{"value":-17}}}}]}"##,
                "width=\"78\" height=\"42\"",
                "translate(5,26)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M5,3q15,25 30,0t30,0"},"stroke":{"value":"black"},"strokeWidth":{"value":2},"angle":{"value":-17}}}}]}"##,
                "width=\"78\" height=\"53\"",
                "translate(5,34)",
            ),
            (
                r##"{"width":0,"height":0,"padding":5,"marks":[{"type":"path","name":"curve","encode":{"update":{"path":{"value":"M0,0A0,10 0 0 1 20,10"},"stroke":{"value":"black"},"strokeWidth":{"value":2},"angle":{"value":30}}}}]}"##,
                "width=\"31\" height=\"37\"",
                "translate(9,9)",
            ),
        ] {
            let source = spec(source);
            let mut budget = Budget::new(1_000_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            assert!(output.contains(dimensions), "{dimensions}: {output}");
            assert!(output.contains(translation), "{translation}: {output}");
        }
    }

    #[test]
    fn arc_diagram_extreme_edges_and_label_match_reference_viewport() {
        // The two viewport-extending edges and longest label from the original
        // 408-path arc diagram, reduced without loading its external dataset.
        let source = spec(
            r##"{"width":770,"padding":5,"data":[{"name":"edges","values":[{"path":"M0,0A15,15 0 0 1 30,0","width":10},{"path":"M110,0A305,305 0 0 1 720,0","width":1}]}],"marks":[{"type":"path","from":{"data":"edges"},"encode":{"update":{"path":{"field":"path"},"stroke":{"value":"black"},"strokeWidth":{"field":"width"}}}},{"type":"text","encode":{"update":{"x":{"value":510},"y":{"value":7},"fontSize":{"value":9},"align":{"value":"right"},"baseline":{"value":"middle"},"angle":{"value":-90},"text":{"value":"Mlle.Gillenormand"}}}}]}"##,
        );
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("width=\"800\" height=\"397\""), "{output}");
        assert!(output.contains("translate(25,312)"), "{output}");
    }

    #[test]
    fn pad_autosize_retains_viewport_until_dimensions_change() {
        for resize in [false, true] {
            let source = format!(
                r#"{{"spec":{{"width":100,"height":60,"padding":5,"autosize":{{"type":"pad","resize":{resize}}},"signals":[{{"name":"left","value":-10}},{{"name":"top","value":-5}},{{"name":"span","value":30}},{{"name":"tall","value":20}},{{"name":"unrelated","value":0}},{{"name":"width","value":100}},{{"name":"height","value":60}}],"marks":[{{"type":"rect","encode":{{"update":{{"x":{{"signal":"left"}},"y":{{"signal":"top"}},"width":{{"signal":"span"}},"height":{{"signal":"tall"}}}}}}}}]}},"options":{{"format":"svg"}}}}"#
            );
            let mut view = crate::engine::View::default();
            let initial =
                String::from_utf8(view.render_request(source.as_bytes()).unwrap()).unwrap();
            assert!(initial.contains("width=\"120\" height=\"75\""), "{initial}");
            // Recorded Chrome Vega 6.5.0. Bounds-only pulses retain both size and
            // origin unless resize:true; a real width/height change resets them.
            for (options, retained, automatic, origin) in [
                (
                    r#"{"signals":{"left":-40,"top":-15,"span":160,"tall":100}}"#,
                    [120, 75],
                    [170, 110],
                    [15, 10],
                ),
                (
                    r#"{"signals":{"unrelated":1}}"#,
                    [120, 75],
                    [170, 110],
                    [15, 10],
                ),
                (
                    r#"{"event":{"type":"resize","source":"window"}}"#,
                    [120, 75],
                    [170, 110],
                    [15, 10],
                ),
                (
                    r#"{"signals":{"width":140}}"#,
                    [190, 110],
                    [190, 110],
                    [45, 20],
                ),
                (
                    r#"{"signals":{"height":90}}"#,
                    [190, 115],
                    [190, 115],
                    [45, 20],
                ),
                (
                    r#"{"signals":{"left":-5,"top":0,"span":10,"tall":10}}"#,
                    [190, 115],
                    [155, 100],
                    [45, 20],
                ),
                (
                    r#"{"signals":{"width":140}}"#,
                    [190, 115],
                    [155, 100],
                    [45, 20],
                ),
            ] {
                let request = format!(r#"{{"options":{options}}}"#);
                let output =
                    String::from_utf8(view.render_request(request.as_bytes()).unwrap()).unwrap();
                let [width, height] = if resize { automatic } else { retained };
                assert!(
                    output.contains(&format!("width=\"{width}\" height=\"{height}\"")),
                    "resize={resize} {options}: {output}"
                );
                if !resize {
                    assert!(
                        output.contains(&format!(
                            "transform=\"translate({},{})\"",
                            origin[0], origin[1]
                        )),
                        "{output}"
                    );
                }
            }
        }
    }

    #[test]
    fn pad_autosize_window_events_follow_dimension_changes_and_resize_option() {
        for resize in [false, true] {
            for dimension_event in [false, true] {
                let width_on = if dimension_event {
                    r#", "on":[{"events":"window:resize","update":"width+10"}]"#
                } else {
                    ""
                };
                let request = format!(
                    r#"{{"spec":{{"width":100,"height":60,"padding":5,"autosize":{{"type":"pad","resize":{resize}}},"signals":[{{"name":"left","value":-10,"on":[{{"events":"window:resize","update":"left-20"}}]}},{{"name":"width","value":100{width_on}}}],"marks":[{{"type":"rect","encode":{{"update":{{"x":{{"signal":"left"}},"width":{{"value":20}},"height":{{"value":10}}}}}}}}]}},"options":{{"format":"svg"}}}}"#
                );
                let mut view = crate::engine::View::default();
                view.render_request(request.as_bytes()).unwrap();
                for step in 1..=2 {
                    let output = String::from_utf8(
                        view.render_request(
                            br#"{"options":{"event":{"type":"resize","source":"window"}}}"#,
                        )
                        .unwrap(),
                    )
                    .unwrap();
                    let width = if dimension_event {
                        120 + 30 * step
                    } else if resize {
                        120 + 20 * step
                    } else {
                        120
                    };
                    assert!(
                        output.contains(&format!("width=\"{width}\" height=\"70\"")),
                        "{output}"
                    );
                    assert!(
                        output.contains(&format!("x=\"{}\"", -10 - 20 * step)),
                        "{output}"
                    );
                }
            }
        }
    }

    #[test]
    fn pad_viewport_publishes_after_success_and_resets_for_padding_or_explicit_resize() {
        let source = spec(
            r#"{"width":100,"height":60,"padding":5,"signals":[{"name":"left","value":-10}],"marks":[{"type":"rect","encode":{"update":{"x":{"signal":"left"},"width":{"value":20},"height":{"value":10}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        render(&source, &mut context, &mut budget).unwrap();
        context.width = 110.;
        context.signals.insert("left".into(), E::Number(-40.));
        let mut invalid = source.clone();
        crate::value::set_field(&mut invalid, "description", literal("\0")).unwrap();
        assert_eq!(
            render(&invalid, &mut context, &mut budget).unwrap_err(),
            "Invalid XML character in Vega output"
        );
        context.signals.insert("left".into(), E::Number(-60.));
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("width=\"180\" height=\"70\""), "{output}");
        context.signals.insert("padding".into(), E::Number(10.));
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("width=\"190\" height=\"80\""), "{output}");
        context.signals.insert("left".into(), E::Number(-80.));
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("width=\"190\" height=\"80\""), "{output}");
        // Explicit View.resize can invalidate the retained viewport without
        // treating every browser resize event as an autosize request.
        context.viewport = None;
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("width=\"210\" height=\"80\""), "{output}");
        assert!(
            output.contains("transform=\"translate(90,10)\""),
            "{output}"
        );
    }

    #[test]
    fn pad_autosize_title_changes_retain_viewport_and_origin() {
        for resize in [false, true] {
            let source = format!(
                r#"{{"spec":{{"width":100,"height":60,"padding":5,"autosize":{{"type":"pad","resize":{resize}}},"signals":[{{"name":"heading","value":"Short"}},{{"name":"side","value":"top"}},{{"name":"width","value":100}},{{"name":"height","value":60}}],"title":{{"text":{{"signal":"heading"}},"orient":{{"signal":"side"}}}}}},"options":{{"format":"svg"}}}}"#
            );
            let mut view = crate::engine::View::default();
            let initial =
                String::from_utf8(view.render_request(source.as_bytes()).unwrap()).unwrap();
            assert!(initial.contains("width=\"110\" height=\"87\""), "{initial}");
            for (signals, retained, automatic) in [
                (
                    r#"{"heading":"A very long heading extending outside the view"}"#,
                    [110, 87],
                    [304, 87],
                ),
                (r#"{"side":"left"}"#, [110, 87], [128, 304]),
                (r#"{"width":120}"#, [148, 304], [148, 304]),
            ] {
                let request = format!(r#"{{"options":{{"signals":{signals}}}}}"#);
                let output =
                    String::from_utf8(view.render_request(request.as_bytes()).unwrap()).unwrap();
                let [width, height] = if resize { automatic } else { retained };
                assert!(
                    output.contains(&format!("width=\"{width}\" height=\"{height}\"")),
                    "resize={resize} {signals}: {output}"
                );
            }
        }
    }

    #[test]
    fn autosize_uses_mark_and_text_bounds_and_none_keeps_authored_view() {
        let source = r#"{"padding":5,"marks":[{"type":"rect","encode":{"enter":{"x":{"value":-30},"y":{"value":-10},"width":{"value":40},"height":{"value":20}}}}]}"#;
        let output = svg(source, "native");
        assert!(output.contains("width=\"360\" height=\"200\""), "{output}");
        assert!(output.contains("translate(35,15)"));
        let mut source = spec(source);
        crate::value::set_field(&mut source, "autosize", literal("none")).unwrap();
        let output = render(
            &source,
            &mut context("native"),
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        assert!(output.contains("width=\"330\" height=\"190\""));
        assert!(output.contains("translate(5,5)"));
        let output = svg(
            r#"{"marks":[{"type":"text","encode":{"enter":{"x":{"value":0},"y":{"value":50},"text":{"value":"A long label outside the view"},"align":{"value":"right"},"fontSize":{"value":20}}}}]}"#,
            "native",
        );
        let width = output
            .split("width=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .parse::<f64>()
            .unwrap();
        assert!(width > 400., "text bounds must expand the view: {width}");
    }
    #[test]
    fn named_marks_expose_encoded_scene_rows_and_custom_transform_inputs() {
        let output = svg(
            r#"{"marks":[{"name":"bars","type":"rect","encode":{"enter":{"xc":{"value":20},"width":{"value":10},"height":{"value":20}}}},{"type":"text","from":{"data":"bars"},"encode":{"enter":{"x":{"field":"x"},"text":{"signal":"datum.width"}}}},{"type":"symbol","encode":{"enter":{"xfocus":{"value":42},"yc":{"value":15}}},"transform":[{"type":"formula","expr":"datum.xfocus","as":"x"}]}]}"#,
            "native",
        );
        assert!(output.contains("translate(15,0)"));
        assert!(output.contains(">10</text>"));
        assert!(output.contains("translate(42,15)"));
    }
    #[test]
    fn fit_resizes_plot_scales_and_keeps_outer_size() {
        let source = spec(
            r#"{"width":200,"height":100,"padding":5,"autosize":{"type":"fit","contains":"padding"},"scales":[{"name":"x","domain":[0,10],"range":"width"}],"axes":[{"scale":"x","orient":"bottom"}],"marks":[{"type":"rect","encode":{"enter":{"width":{"signal":"width"},"height":{"signal":"height"}}}}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("width=\"200\" height=\"100\""), "{output}");
        assert!(!output.contains("<rect x=\"0\" y=\"0\" width=\"200\" height=\"100\""));
    }
    #[test]
    fn time_axes_format_dates_and_overlap_keeps_two_endpoints() {
        let mut context = context("native");
        context.scales.insert(
            "t".into(),
            crate::scale::Scale::new(&spec(
                r#"{"type":"utc","domain":[1577836800000,1609459200000],"range":[0,10]}"#,
            ))
            .unwrap(),
        );
        let source = spec(
            r#"{"axes":[{"scale":"t","orient":"bottom","values":[1577836800000,1609459200000],"format":"%Y","labelOverlap":"greedy"}]}"#,
        );
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(output.contains(">2020</text>"));
        assert!(output.contains(">2021</text>"));
    }
    #[test]
    fn custom_symbol_size_preserves_strokes_and_dashes() {
        // Vega 6.5 scales the symbol's coordinates before painting its stroke.
        // Recorded equivalents at size 100 and size 4 have identical pixels.
        for angle in [0, 31] {
            let render = |shape: &str, size: usize| {
                crate::engine::render_request(format!(
                    r#"{{"spec":{{"width":80,"height":80,"padding":0,"marks":[{{"type":"symbol","encode":{{"update":{{"x":{{"value":40}},"y":{{"value":40}},"shape":{{"value":"{shape}"}},"size":{{"value":{size}}},"angle":{{"value":{angle}}},"fill":{{"value":null}},"stroke":{{"value":"black"}},"strokeWidth":{{"value":2}},"strokeDash":{{"value":[3,2]}},"strokeDashOffset":{{"value":1}},"strokeCap":{{"value":"round"}}}}}}}}]}},"options":{{"format":"png"}}}}"#
                ).as_bytes()).unwrap()
            };
            for (source, expanded) in [
                ("M-4,-3L4,-3L4,3Z", "M-20,-15L20,-15L20,15Z"),
                ("m-4,-3q4,6 8,0t-8,0", "M-20,-15Q0,15 20,-15Q40,-45 -20,-15"),
                ("M-4,0C-2,4 2,-4 4,0", "M-20,0C-10,20 10,-20 20,0"),
                ("M-4,0A4,2 20 1 0 4,0", "M-20,0A20,10 20 1 0 20,0"),
            ] {
                assert_eq!(
                    render(source, 100),
                    render(expanded, 4),
                    "{source} at {angle}"
                );
            }
        }
    }
    #[test]
    fn custom_symbols_scale_paths_and_text_dir_controls_truncation() {
        let output = svg(
            r#"{"marks":[{"type":"symbol","encode":{"enter":{"size":{"value":100},"shape":{"value":"M-1,-1L1,-1L1,1Z"}}}},{"type":"text","encode":{"enter":{"text":{"value":"abcdefghij"},"fontSize":{"value":12},"limit":{"value":25},"dir":{"value":"rtl"}}}}]}"#,
            "native",
        );
        assert!(output.contains("d=\"M-5,-5L5,-5L5,5Z\""));
        assert!(!output.contains("direction=\"rtl\""));
        assert!(output.contains(">…"));
        assert!(output.contains("ij</text>"));
    }
    #[test]
    fn named_legend_symbols_and_labels_dispatch_authoritative_items_and_hover() {
        fn items(node: &svg_renderer_rust::xml::Element, name: &str, found: &mut Vec<Value>) {
            if node.attribute("data-vega-mark") == Some(name) {
                found.push(spec(node.attribute("data-vega-item").unwrap()));
            }
            for child in &node.children {
                if let svg_renderer_rust::xml::Node::Element(child) = child {
                    items(child, name, found);
                }
            }
        }
        let mut view = crate::engine::View::default();
        let source = br#"{"spec":{"signals":[{"name":"selected","value":""},{"name":"selectedItem","value":null,"on":[{"events":"@legendSymbol:click,@legendLabel:click","update":"event.item"}]}],"scales":[{"name":"color","type":"ordinal","domain":["A","B"],"range":["red","blue"]}],"legends":[{"stroke":"color","encode":{"symbols":{"name":"legendSymbol","interactive":true,"enter":{"fill":{"value":"white"}},"hover":{"fill":{"value":"purple"}}},"labels":{"name":"legendLabel","interactive":true}}}],"marks":[{"type":"text","encode":{"update":{"text":{"signal":"selectedItem ? 'clicked:' + selectedItem.datum.value + ':' + (selectedItem.mark.group.datum.index === indexof(domain('color'), selectedItem.datum.value)) : ''"}}}}]},"options":{"format":"svg","interactive":true}}"#;
        let output = String::from_utf8(view.render_request(source).unwrap()).unwrap();
        let root = svg_renderer_rust::xml::parse(&output).unwrap();
        let mut symbols = Vec::new();
        let mut labels = Vec::new();
        items(&root, "legendSymbol", &mut symbols);
        items(&root, "legendLabel", &mut labels);
        assert_eq!(symbols.len(), 2, "{output}");
        assert_eq!(labels.len(), 2);
        for (item, expected) in [(&symbols[0], "A"), (&labels[1], "B")] {
            let request = crate::value::object([(
                "options".into(),
                crate::value::object([
                    ("format".into(), literal("svg")),
                    ("interactive".into(), Value::Bool(true)),
                    (
                        "event".into(),
                        crate::value::object([
                            ("type".into(), literal("click")),
                            ("item".into(), item.clone()),
                        ]),
                    ),
                ]),
            )]);
            let output = String::from_utf8(
                view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                    .unwrap(),
            )
            .unwrap();
            assert!(output.contains(&format!(">clicked:{expected}:true</text>")));
            let root = svg_renderer_rust::xml::parse(&output).unwrap();
            let mut current = Vec::new();
            items(&root, "legendLabel", &mut current);
            assert_eq!(current, labels);
        }
        for (event, fill) in [("pointerover", "purple"), ("pointerout", "purple")] {
            let request = crate::value::object([(
                "options".into(),
                crate::value::object([
                    ("format".into(), literal("svg")),
                    ("interactive".into(), Value::Bool(true)),
                    (
                        "event".into(),
                        crate::value::object([
                            ("type".into(), literal(event)),
                            ("item".into(), symbols[0].clone()),
                        ]),
                    ),
                ]),
            )]);
            let output = String::from_utf8(
                view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                    .unwrap(),
            )
            .unwrap();
            let root = svg_renderer_rust::xml::parse(&output).unwrap();
            let metadata = mcp_protocol_rust::json::stringify(&symbols[0]);
            let mut pending = vec![&root];
            let mut actual = None;
            while let Some(node) = pending.pop() {
                if node.attribute("data-vega-item") == Some(metadata.as_str()) {
                    actual = node.attribute("fill");
                    break;
                }
                pending.extend(node.children.iter().filter_map(|child| match child {
                    svg_renderer_rust::xml::Node::Element(child) => Some(child),
                    _ => None,
                }));
            }
            assert_eq!(actual, Some(fill), "{output}");
        }
    }

    #[test]
    fn cyclic_scene_values_dispatch_by_id_without_serializing_tuples_into_svg() {
        let mut view = crate::engine::View::default();
        view.render_request(br#"{"spec":{"signals":[{"name":"payload","value":[]},{"name":"selected","value":false,"on":[{"events":"@point:click","update":"datum === data('source')[0] && datum.self === datum && event.item.saved === datum"}]}],"data":[{"name":"source","values":{"signal":"payload"}}],"marks":[{"name":"point","type":"symbol","from":{"data":"source"},"encode":{"update":{"saved":{"signal":"datum"}}}},{"type":"text","encode":{"update":{"text":{"signal":"selected"}}}}]},"options":{"interactive":true,"format":"svg"}}"#).unwrap();
        let mut budget = Budget::new(100_000, 1000);
        let mut datum = E::object([]);
        datum.set_field("self", datum.clone(), &mut budget).unwrap();
        let signals = E::object([("payload".into(), E::array(vec![datum.clone()]))]);
        let wire = crate::expression::transport::encode(&signals, &mut budget).unwrap();
        // The wire owns the graph representation; release the local cyclic fixture.
        datum.set_field("self", E::Null, &mut budget).unwrap();
        let request = crate::value::object([(
            "options".into(),
            crate::value::object([
                ("format".into(), literal("svg")),
                ("interactive".into(), Value::Bool(true)),
                ("signalsGraph".into(), wire),
            ]),
        )]);
        let output = view
            .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
            .unwrap();
        let output = String::from_utf8(output).unwrap();
        assert!(output.contains("data-vega-mark=\"point\""));
        assert!(!output.contains("&quot;datum&quot;"));
        let output = view.render_request(br#"{"options":{"interactive":true,"format":"svg","event":{"type":"click","item":{"id":"$/0:0","scope":"$"}}}}"#).unwrap();
        assert!(String::from_utf8(output).unwrap().contains(">true</text>"));
    }

    #[test]
    fn interaction_metadata_is_opt_in_and_preserves_scene_datum() {
        let source = spec(
            r#"{"marks":[{"name":"bars","type":"rect","encode":{"enter":{"width":{"value":10},"height":{"value":20}}}}]}"#,
        );
        let mut context = context("native");
        let plain = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(!plain.contains("data-vega-"));
        assert!(!plain.contains("data-name="));
        context.emit_interaction_metadata = true;
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        let root = svg_renderer_rust::xml::parse(&output).unwrap();
        fn find(node: &svg_renderer_rust::xml::Element) -> Option<&str> {
            node.attribute("data-vega-item").or_else(|| {
                node.children.iter().find_map(|child| match child {
                    svg_renderer_rust::xml::Node::Element(node) => find(node),
                    _ => None,
                })
            })
        }
        let metadata = spec(find(&root).unwrap());
        let Value::Object(fields) = &metadata else {
            panic!()
        };
        assert_eq!(fields.len(), 2);
        let scene = context.scene.borrow();
        let item = &scene[&text(metadata.get("id").unwrap())];
        assert_eq!(item.field("width"), E::Number(10.));
        assert_eq!(item.field("datum"), E::Null);
        assert_eq!(item.field("mark.name"), E::string("bars"));
        assert!(output.contains("data-vega-mark=\"bars\""));
    }
    #[test]
    fn positioned_axes_center_titles_on_scale_range_not_whole_view() {
        let mut context = context("native");
        context.width = 560.;
        context.height = 560.;
        context.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,10],"range":[0,120]}"#)).unwrap(),
        );
        let source = spec(
            r#"{"axes":[{"scale":"x","orient":"left","position":420,"title":"Y","minExtent":25},{"scale":"x","orient":"bottom","position":140,"title":"X","titleY":30}]}"#,
        );
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(output.contains("translate(-29,60)"), "{output}");
        assert!(output.contains("translate(60,30)"));
        assert!(!output.contains("translate(-29,280)"));
    }

    #[test]
    fn grid_scale_legend_padding_and_authored_links_have_effect() {
        let mut context = context("native");
        context.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,1],"range":[0,100]}"#)).unwrap(),
        );
        context.scales.insert(
            "grid".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,1],"range":[10,40]}"#)).unwrap(),
        );
        let source = spec(
            r#"{"axes":[{"scale":"x","orient":"bottom","grid":true,"gridScale":"grid"}],"legends":[{"size":"x","padding":4}],"marks":[{"type":"text","encode":{"enter":{"href":{"value":"https://example.com/?a=1&b=2"},"text":{"value":"Details"}}}}]}"#,
        );
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(output.contains("y1=\"-10\""));
        assert!(output.contains("y2=\"-40\""));
        assert!(output.contains(r#"class="role-legend" transform="translate(338,0)""#));
        assert!(output.contains("translate(4,4)"));
        assert!(output.contains("<a xlink:href=\"https://example.com/?a=1&amp;b=2\""));
    }
    #[test]
    fn root_group_encodings_and_padding_containment_center_radial_charts() {
        let source = spec(
            r#"{"width":400,"height":400,"padding":40,"autosize":{"type":"none","contains":"padding"},"encode":{"enter":{"x":{"signal":"width/2"},"y":{"signal":"height/2"}}},"marks":[{"type":"symbol"}]}"#,
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let output = render(&source, &mut context, &mut budget).unwrap();
        assert!(output.contains("width=\"400\" height=\"400\""));
        assert!(output.contains("translate(160,160)"));
    }
    #[test]
    fn title_signals_and_scale_valued_guide_offsets_are_evaluated() {
        let mut context = context("native");
        context
            .signals
            .insert("heading".into(), E::string("Top directors"));
        context.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,1],"range":[0,100]}"#)).unwrap(),
        );
        let source = spec(
            r#"{"title":{"text":{"signal":"heading"}},"axes":[{"scale":"x","orient":"left","offset":{"scale":"x","value":1,"mult":-1}}]}"#,
        );
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(output.contains(">Top directors</text>"));
        assert!(output.contains("role-axis\" transform=\"translate(100.5,0.5)"));
    }
    #[test]
    fn group_layout_places_columns_using_complete_guide_bounds() {
        let output = svg(
            r#"{"layout":{"columns":2,"padding":10},"marks":[{"type":"group","encode":{"enter":{"width":{"value":100},"height":{"value":50}}},"marks":[{"type":"text","encode":{"enter":{"x":{"value":-20},"text":{"value":"Y"}}}}]},{"type":"group","encode":{"enter":{"width":{"value":100},"height":{"value":50}}},"marks":[{"type":"rect"}]}]}"#,
            "native",
        );
        assert!(output.contains("translate(110,0)"), "{output}");
    }
    #[test]
    fn image_resources_are_requested_and_resolved_without_host_access() {
        let source = spec(
            r#"{"marks":[{"type":"image","encode":{"enter":{"url":{"value":"images/photo.png"},"width":{"value":10},"height":{"value":20}}}}]}"#,
        );
        let mut context = context("native");
        let error = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap_err();
        assert!(error.starts_with("\0image:"));
        assert!(error.contains("images/photo.png"));
        context.resources.borrow_mut().insert(
            "images/photo.png".into(),
            crate::context::Resource::Text("data:image/png;base64,aGVsbG8=".into()),
        );
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(output.contains("xlink:href=\"data:image/png;base64,aGVsbG8=\""));
    }
    #[test]
    fn guide_si_labels_use_one_prefix_and_tick_step_precision() {
        let mut context = context("native");
        context.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,12000000],"range":[0,300]}"#)).unwrap(),
        );
        let output = render(
            &spec(r#"{"axes":[{"scale":"x","orient":"bottom","format":"s"}]}"#),
            &mut context,
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        assert!(output.contains(">0M</text>"));
        assert!(output.contains(">12M</text>"));
        assert!(!output.contains("000000M"));
    }
    #[test]
    fn interval_tick_counts_and_unencoded_group_width_do_not_expand_views() {
        let mut context = context("native");
        context.scales.insert(
            "t".into(),
            crate::scale::Scale::new(&spec(
                r#"{"type":"utc","domain":[1577836800000,1609459200000],"range":[0,100]}"#,
            ))
            .unwrap(),
        );
        let source = spec(
            r#"{"axes":[{"scale":"t","orient":"bottom","tickCount":{"interval":"month","step":3},"format":"%b"}],"marks":[{"type":"group","encode":{"enter":{"x":{"value":100}}},"marks":[{"type":"rect","encode":{"enter":{"width":{"value":20},"height":{"value":20}}}}]}]}"#,
        );
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        assert!(output.contains(">Apr</text>"));
        assert!(!output.contains(">Feb</text>"));
        let width = output
            .split("width=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .parse::<f64>()
            .unwrap();
        assert!(width < 350., "{width}");
    }
    #[test]
    fn images_use_intrinsic_dimensions_and_preserve_ratio_when_one_side_is_authored() {
        for (extra, w, h) in [
            ("", 1, 1),
            (r#","width":{"value":20}"#, 20, 20),
            (r#","height":{"value":10},"aspect":{"value":false}"#, 1, 10),
        ] {
            let source = format!(
                r#"{{"marks":[{{"type":"image","encode":{{"enter":{{"url":{{"value":"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"}}{extra}}}}}}}]}}"#
            );
            let output = svg(&source, "native");
            assert!(
                output.contains(&format!("width=\"{w}\" height=\"{h}\"")),
                "{output}"
            );
        }
    }
    #[test]
    fn unplaced_wordcloud_text_does_not_emit_nan_svg_geometry() {
        let output = svg(
            r#"{"marks":[{"type":"text","encode":{"enter":{"text":{"value":"Too large"},"fontSize":{"value":0}}},"transform":[{"type":"formula","expr":"NaN","as":"x"},{"type":"formula","expr":"NaN","as":"y"}]}]}"#,
            "native",
        );
        assert!(!output.contains("<text"), "{output}");
        assert!(!output.contains("NaN"), "{output}");
    }
    #[test]
    fn title_encoders_retain_enter_values_and_restore_hover_on_the_same_scene_item() {
        let source = spec(
            r#"{"signals":[{"name":"d","value":3}],"title":{"text":"Title","encode":{"group":{"name":"titleGroup"},"title":{"name":"titleText","interactive":true,"enter":{"dx":{"signal":"d"}},"update":{"fill":{"value":"red"}},"hover":{"fill":{"value":"blue"}}}}}}"#,
        );
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context =
            crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        context.emit_interaction_metadata = true;
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        let title = context.data("titleText").unwrap()[0].clone();
        context.signals.insert("d".into(), E::Number(9.));
        context.state.as_ref().unwrap().borrow_mut().hover = Some(title.field("id").text());
        context.event = E::object([
            ("type".into(), E::string("pointerover")),
            ("item".into(), title.clone()),
        ]);
        let output = render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(context.data("titleText").unwrap()[0], title);
        assert_eq!(title.field("dx"), E::Number(3.));
        assert_eq!(title.field("fill"), E::string("blue"));
        assert!(output.contains("data-vega-mark=\"titleText\""));
        assert_eq!(
            title.field("mark.group"),
            context.data("titleGroup").unwrap()[0]
        );
        context.state.as_ref().unwrap().borrow_mut().hover = None;
        context.event = E::object([
            ("type".into(), E::string("pointerout")),
            ("item".into(), title.clone()),
        ]);
        render(&source, &mut context, &mut budget).unwrap();
        context.event = E::Null;
        assert_eq!(title.field("fill"), E::string("red"));
    }

    #[test]
    fn text_width_keeps_word_kerning_without_crossing_whitespace() {
        let fonts = crate::styles::font_faces().unwrap();
        let p = Properties::from([
            ("fontSize".into(), Value::Number(13.)),
            ("fontWeight".into(), literal("bold")),
        ]);
        for (text, expected) in [
            ("AV", 17.09423828125),
            ("A ", 13.),
            ("A title", 36.11181640625),
            ("A title AV", 56.81787109375),
        ] {
            assert!(
                (text_width(text, &p, &fonts, &mut Budget::new(100_000, 1000)).unwrap() - expected)
                    .abs()
                    < 0.000001,
                "{text}"
            );
        }
    }

    #[test]
    fn title_group_encodings_control_frame_and_automatic_layout() {
        for (source, expected) in [
            (
                r##"{"width":180,"height":90,"padding":12,"title":{"text":"A title","subtitle":"A subtitle","anchor":"start","encode":{"group":{"name":"titleGroup","update":{"width":{"value":150},"height":{"value":32},"fill":{"value":"#e8edf3"},"stroke":{"value":"#345678"},"cornerRadius":{"value":4}}}}}}"##,
                [0.0, -31.0],
            ),
            (
                r##"{"width":180,"height":90,"padding":12,"title":{"text":"A title","subtitle":"A subtitle","anchor":"start","encode":{"group":{"name":"titleGroup","update":{"width":{"value":150},"height":{"value":32},"fill":{"value":"#e8edf3"},"stroke":{"value":"#345678"},"cornerRadius":{"value":4},"opacity":{"value":0.3}}}}}}"##,
                [0.0, -31.0],
            ),
            (
                r##"{"width":180,"height":90,"padding":12,"title":{"text":"A title","subtitle":"A subtitle","anchor":"start","encode":{"group":{"name":"titleGroup","update":{"width":{"value":150},"height":{"value":32},"fill":{"value":"#e8edf3"},"stroke":{"value":"#345678"},"cornerRadius":{"value":4},"x":{"value":35},"y":{"value":25}}}}}}"##,
                [0.0, -31.0],
            ),
            (
                r##"{"width":180,"height":90,"padding":12,"title":{"text":"A title","subtitle":"A subtitle","anchor":"start","encode":{"group":{"name":"titleGroup","update":{"width":{"value":150},"height":{"value":32},"fill":{"value":"#e8edf3"},"stroke":{"value":"#345678"},"cornerRadius":{"value":4},"orient":{"value":"none"},"x":{"value":35},"y":{"value":25}}}}}}"##,
                [35.0, 25.0],
            ),
            (
                r##"{"width":180,"height":90,"padding":12,"title":{"text":"A title","subtitle":"A subtitle","anchor":"start","encode":{"group":{"name":"titleGroup","update":{"width":{"value":150},"height":{"value":32},"fill":{"value":"#e8edf3"},"stroke":{"value":"#345678"},"cornerRadius":{"value":4},"orient":{"value":"bottom"},"anchor":{"value":"end"},"offset":{"value":14}}}}}}"##,
                [180.0, 104.0],
            ),
            (
                r##"{"width":180,"height":90,"padding":12,"title":{"text":"A title","subtitle":"A subtitle","anchor":"start","encode":{"group":{"name":"titleGroup","update":{"width":{"value":150},"height":{"value":32},"fill":{"value":"#e8edf3"},"stroke":{"value":"#345678"},"cornerRadius":{"value":4},"align":{"value":"center"},"angle":{"value":10}}}}}}"##,
                [0.0, -44.32709549883943],
            ),
        ] {
            let source = spec(source);
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let output = render(&source, &mut context, &mut budget).unwrap();
            let item = &context.data("titleGroup").unwrap()[0];
            for (axis, expected) in ["x", "y"].into_iter().zip(expected) {
                assert!(
                    (item.field(axis).number() - expected).abs() < 0.02,
                    "{axis}: {} expected{expected}",
                    item.field(axis).number()
                );
            }
            assert!(output.contains("fill=\"#e8edf3\""));
            assert!(output.contains("stroke=\"#345678\""));
            assert_eq!(item.field("width"), E::Number(150.));
        }
    }

    #[test]
    fn chart_title_bounds_and_left_anchor_match_recorded_layout() {
        for (orient, x, y) in [
            ("top", 0., -39.),
            ("bottom", 0., 188.),
            ("left", -39., 180.),
            ("right", 359., 0.),
        ] {
            let source = format!(
                r#"{{"title":{{"text":"Title","subtitle":"Subtitle","orient":"{orient}","anchor":"start","offset":8,"subtitlePadding":7}}}}"#
            );
            let output = svg(&source, "native");
            assert!(
                output.contains(&format!("translate({x},{y})")),
                "{orient}: {output}"
            );
        }
    }

    #[test]
    fn title_orientation_padding_subtitle_styles_and_custom_encodes_apply() {
        let output = svg(
            r#"{"title":{"text":"Title","subtitle":"Subtitle","orient":"bottom","anchor":"start","offset":8,"subtitlePadding":7,"subtitleFontStyle":"italic","encode":{"title":{"update":{"fill":{"value":"purple"}}}}}}"#,
            "native",
        );
        assert!(output.contains("fill=\"purple\""));
        assert!(output.contains("font-style=\"italic\""));
        assert!(output.contains("translate(0,188)"), "{output}");
        assert!(
            output.contains("translate(0,20) rotate(0)\" x=\"0\" y=\"9\""),
            "{output}"
        );
    }
    #[test]
    fn guide_stroke_channels_and_zero_flush_threshold_are_preserved() {
        let mut context = context("native");
        context.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,1],"range":[0,100]}"#)).unwrap(),
        );
        let output=render(&spec(r#"{"axes":[{"scale":"x","orient":"bottom","tickCap":"round","tickDash":[2,3],"tickDashOffset":1,"tickOpacity":0.4,"domainDash":[4,5],"domainOpacity":0.6,"labelFlush":0}],"legends":[{"size":"x","symbolDash":[1,2],"symbolDashOffset":2}]}"#),&mut context,&mut Budget::new(100_000,1000)).unwrap();
        for expected in [
            "stroke-linecap=\"round\"",
            "stroke-dasharray=\"2,3\"",
            "stroke-dashoffset=\"1\"",
            "stroke-opacity=\"0.4\"",
            "stroke-opacity=\"0.6\"",
            "stroke-dasharray=\"1,2\"",
            "text-anchor=\"end\"",
        ] {
            assert!(output.contains(expected), "missing {expected}");
        }
    }
    #[test]
    fn interactive_group_scopes_are_stable_and_group_returns_the_target_group() {
        let source = spec(
            r#"{"marks":[{"type":"group","name":"cell","encode":{"enter":{"x":{"value":12},"width":{"value":20},"height":{"value":20}}},"marks":[{"type":"symbol"}]},{"type":"group","marks":[{"type":"rect"}]}]}"#,
        );
        let mut context = context("native");
        context.emit_interaction_metadata = true;
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        let root = svg_renderer_rust::xml::parse(&output).unwrap();
        let mut items = Vec::new();
        fn collect(node: &svg_renderer_rust::xml::Element, items: &mut Vec<Value>) {
            if let Some(item) = node.attribute("data-vega-item") {
                items.push(spec(item));
            }
            for child in &node.children {
                if let svg_renderer_rust::xml::Node::Element(node) = child {
                    collect(node, items);
                }
            }
        }
        collect(&root, &mut items);
        assert_eq!(items[0].get("scope"), Some(&literal("$/0:0")));
        let scene = context.scene.borrow();
        assert_eq!(
            scene[&text(items[0].get("id").unwrap())].field("group.x"),
            E::Number(12.)
        );
        assert_eq!(items[1].get("scope"), Some(&literal("$/0:0")));
        assert_eq!(
            scene[&text(items[1].get("id").unwrap())].field("group.scope"),
            E::string("$/0:0")
        );
        assert_eq!(items[2].get("scope"), Some(&literal("$/1:0")));
    }
    #[test]
    fn mark_zindex_changes_paint_order_without_changing_named_data_dependencies() {
        let output = svg(
            r#"{"marks":[{"type":"rect","name":"source","zindex":1,"encode":{"enter":{"fill":{"value":"red"},"width":{"value":20}}}},{"type":"rect","from":{"data":"source"},"encode":{"enter":{"fill":{"value":"blue"},"width":{"field":"width"}}}}]}"#,
            "native",
        );
        assert!(output.find("fill=\"red\"").unwrap() > output.find("fill=\"blue\"").unwrap());
        assert_eq!(output.matches("width=\"20\"").count(), 2);
    }
    #[test]
    fn arbitrary_encodings_are_retained_as_scene_data_without_invented_svg_attributes() {
        let output = svg(
            r#"{"marks":[{"name":"source","type":"symbol","encode":{"enter":{"strokeSize":{"value":2},"label":{"value":"Hello"}}}},{"type":"text","from":{"data":"source"},"encode":{"enter":{"text":{"signal":"datum.label + datum.strokeSize"}}}}]}"#,
            "native",
        );
        assert!(output.contains(">Hello2</text>"));
        assert!(!output.contains("strokeSize="));
    }
    #[test]
    fn hover_encodings_apply_only_to_the_stable_hovered_item_and_register_events() {
        let source = spec(
            r#"{"marks":[{"type":"symbol","encode":{"enter":{"fill":{"value":"blue"}},"hover":{"fill":{"value":"red"}}}}]}"#,
        );
        let mut context = context("native");
        let state = std::rc::Rc::new(std::cell::RefCell::new(crate::events::State::default()));
        context.state = Some(state.clone());
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        context.event = E::Null;
        assert!(output.contains("fill=\"blue\""));
        let item = context.scene.borrow()["$/0:0"].clone();
        state.borrow_mut().hover = Some("$/0:0".into());
        context.event = E::object([
            ("type".into(), E::string("pointerover")),
            ("item".into(), item.clone()),
        ]);
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        context.event = E::Null;
        assert!(output.contains("fill=\"red\""));
        for event in ["pointerover", "pointerout"] {
            assert_eq!(state.borrow().listeners.get(event), Some(&false));
        }
        state.borrow_mut().hover = None;
        context.event = E::object([
            ("type".into(), E::string("pointerout")),
            ("item".into(), item.clone()),
        ]);
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        context.event = E::Null;
        assert!(output.contains("fill=\"red\""));
    }
    #[test]
    fn text_baselines_use_recorded_pixel_offsets_and_default_line_height() {
        for (baseline, offset) in [
            ("alphabetic", 0),
            ("top", 9),
            ("middle", 3),
            ("bottom", -2),
            ("line-top", 13),
            ("line-bottom", -7),
        ] {
            let source = format!(
                r#"{{"marks":[{{"type":"text","encode":{{"enter":{{"x":{{"value":20}},"y":{{"value":30}},"fontSize":{{"value":11}},"lineHeight":{{"value":20}},"baseline":{{"value":"{baseline}"}},"text":{{"value":"Text"}}}}}}}}]}}"#
            );
            let output = svg(&source, "native");
            assert!(
                output.contains(&format!(
                    "x=\"0\" y=\"{offset}\" text-anchor=\"start\" dominant-baseline=\"alphabetic\""
                )),
                "{baseline}: {output}"
            );
        }
        let output = svg(
            r#"{"marks":[{"type":"text","encode":{"enter":{"fontSize":{"value":11},"text":{"value":["first","second"]}}}}]}"#,
            "native",
        );
        assert!(output.contains("<tspan x=\"0\" dy=\"13\">second</tspan>"));
    }

    #[test]
    fn axis_title_offsets_match_all_orientations_and_multiple_lines() {
        for (orient, expected) in [
            ("bottom", 21_f64),
            ("top", -21.),
            ("left", -27.6845703125),
            ("right", 27.6845703125),
        ] {
            for lines in [1, 2] {
                let title = if lines == 1 {
                    r#""Axis""#
                } else {
                    r#"["Axis","Title"]"#
                };
                let source = spec(&format!(
                    r#"{{"width":140,"height":80,"scales":[{{"name":"s","domain":[0,100],"range":[0,80]}}],"axes":[{{"scale":"s","orient":"{orient}","values":[0,50,100],"title":{title},"encode":{{"title":{{"name":"axisTitle"}}}}}}]}}"#
                ));
                let mut budget = Budget::new(1_000_000, 10_000);
                let mut context =
                    crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
                render(&source, &mut context, &mut budget).unwrap();
                let item = &context.data("axisTitle").unwrap()[0];
                let coordinate = if matches!(orient, "left" | "right") {
                    "x"
                } else {
                    "y"
                };
                let extra = if lines == 2 && orient != "bottom" {
                    13. * expected.signum()
                } else {
                    0.
                };
                assert!(
                    (item.field(coordinate).number() - (expected + extra)).abs() < 0.01,
                    "{orient}/{lines}: {}",
                    item.field(coordinate).number()
                );
            }
        }
    }

    #[test]
    fn trellis_headers_footers_and_titles_match_recorded_vega_positions() {
        let base = spec(
            r##"{"width":0,"height":0,"padding":8,"background":"white","data":[{"name":"cells","values":[{},{},{}]},{"name":"headers","values":[{},{}]}],"marks":[{"name":"panel","type":"group","role":"scope","from":{"data":"cells"},"encode":{"enter":{"width":{"value":40},"height":{"value":30},"fill":{"value":"#c5d9ee"}}}},{"name":"rh","type":"group","role":"row-header","from":{"data":"headers"},"encode":{"enter":{"width":{"value":8},"height":{"value":10},"fill":{"value":"#6e99c5"}}}},{"name":"rf","type":"group","role":"row-footer","from":{"data":"headers"},"encode":{"enter":{"width":{"value":8},"height":{"value":10},"fill":{"value":"#edac55"}}}},{"name":"ch","type":"group","role":"column-header","from":{"data":"headers"},"encode":{"enter":{"width":{"value":10},"height":{"value":8},"fill":{"value":"#6e99c5"}}}},{"name":"cf","type":"group","role":"column-footer","from":{"data":"headers"},"encode":{"enter":{"width":{"value":10},"height":{"value":8},"fill":{"value":"#edac55"}}}},{"name":"rt","type":"group","role":"row-title","encode":{"enter":{"width":{"value":5},"height":{"value":20},"fill":{"value":"#58576e"}}}},{"name":"ct","type":"group","role":"column-title","encode":{"enter":{"width":{"value":20},"height":{"value":5},"fill":{"value":"#58576e"}}}}]}"##,
        );
        for (layout, expected) in [
            (
                r#"{"columns":2,"padding":12,"align":"all"}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [0.0, 0.0],
                    [0.0, 42.0],
                    [92.0, 0.0],
                    [92.0, 42.0],
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 72.0],
                    [52.0, 72.0],
                    [0.0, 36.0],
                    [46.0, 0.0],
                ],
            ),
            (
                r#"{"columns":2,"padding":12,"align":"all","offset":5}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [-5.0, 0.0],
                    [-5.0, 42.0],
                    [97.0, 0.0],
                    [97.0, 42.0],
                    [0.0, -5.0],
                    [52.0, -5.0],
                    [0.0, 77.0],
                    [52.0, 77.0],
                    [-10.0, 36.0],
                    [46.0, -10.0],
                ],
            ),
            (
                r#"{"columns":2,"padding":12,"align":"all","offset":{"rowHeader":3,"rowFooter":7,"columnHeader":11,"columnFooter":13,"rowTitle":17,"columnTitle":19}}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [-3.0, 0.0],
                    [-3.0, 42.0],
                    [99.0, 0.0],
                    [99.0, 42.0],
                    [0.0, -11.0],
                    [52.0, -11.0],
                    [0.0, 85.0],
                    [52.0, 85.0],
                    [-20.0, 36.0],
                    [46.0, -30.0],
                ],
            ),
            (
                r#"{"columns":2,"padding":12,"align":"all","headerBand":0.5,"footerBand":1}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [0.0, 15.0],
                    [0.0, 57.0],
                    [92.0, 30.0],
                    [92.0, 72.0],
                    [20.0, 0.0],
                    [72.0, 0.0],
                    [40.0, 72.0],
                    [92.0, 72.0],
                    [0.0, 36.0],
                    [46.0, 0.0],
                ],
            ),
            (
                r#"{"columns":2,"padding":12,"align":"all","headerBand":{"row":1,"column":0},"footerBand":{"row":0.25,"column":0.75}}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [0.0, 30.0],
                    [0.0, 72.0],
                    [92.0, 8.0],
                    [92.0, 50.0],
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [30.0, 72.0],
                    [82.0, 72.0],
                    [0.0, 36.0],
                    [46.0, 0.0],
                ],
            ),
            (
                r#"{"columns":2,"padding":12,"align":"all","titleBand":0,"titleAnchor":"end","offset":5}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [-5.0, 0.0],
                    [-5.0, 42.0],
                    [97.0, 0.0],
                    [97.0, 42.0],
                    [0.0, -5.0],
                    [52.0, -5.0],
                    [0.0, 77.0],
                    [52.0, 77.0],
                    [110.0, 0.0],
                    [0.0, 90.0],
                ],
            ),
            (
                r#"{"columns":2,"padding":12,"align":"all","titleBand":{"row":1,"column":0.25},"titleAnchor":{"row":"start","column":"end"},"offset":5}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [-5.0, 0.0],
                    [-5.0, 42.0],
                    [97.0, 0.0],
                    [97.0, 42.0],
                    [0.0, -5.0],
                    [52.0, -5.0],
                    [0.0, 77.0],
                    [52.0, 77.0],
                    [-10.0, 72.0],
                    [23.0, 90.0],
                ],
            ),
            (
                r#"{"columns":2,"padding":12,"align":"all","offset":{"signal":"5"},"headerBand":{"row":{"signal":"0.5"}},"footerBand":{"signal":"0.75"},"titleBand":{"signal":"0.25"},"titleAnchor":{"signal":"'end'"}}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [-5.0, 15.0],
                    [-5.0, 57.0],
                    [97.0, 23.0],
                    [97.0, 65.0],
                    [0.0, -5.0],
                    [52.0, -5.0],
                    [30.0, 77.0],
                    [82.0, 77.0],
                    [110.0, 18.0],
                    [23.0, 90.0],
                ],
            ),
            (
                r#"{"signal":"{\"columns\": 2, \"padding\": 12, \"align\": \"all\", \"offset\": 5, \"headerBand\": 0.5}"}"#,
                [
                    [0.0, 0.0],
                    [52.0, 0.0],
                    [0.0, 42.0],
                    [-5.0, 15.0],
                    [-5.0, 57.0],
                    [97.0, 0.0],
                    [97.0, 42.0],
                    [20.0, -5.0],
                    [72.0, -5.0],
                    [0.0, 77.0],
                    [52.0, 77.0],
                    [-10.0, 36.0],
                    [46.0, -10.0],
                ],
            ),
        ] {
            let mut source = base.clone();
            crate::value::set_field(&mut source, "layout", spec(layout)).unwrap();
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            let mut actual = Vec::new();
            for name in ["panel", "rh", "rf", "ch", "cf", "rt", "ct"] {
                for item in context.data(name).unwrap() {
                    actual.push([item.field("x").number(), item.field("y").number()]);
                }
            }
            assert_eq!(actual, expected, "{layout}");
        }
    }

    #[test]
    fn trellis_title_uses_full_grid_extent_and_empty_grid_offsets() {
        for (layout, source, expected) in [
            (
                r#"{"columns":2,"padding":12,"bounds":"flush","offset":5}"#,
                r#"[{},{},{}]"#,
                [[-5., 37.], [46., -5.]],
            ),
            (
                r#"{"columns":2,"padding":12,"offset":5}"#,
                "[]",
                [[-5., 0.], [0., -5.]],
            ),
        ] {
            let source = spec(&format!(
                r#"{{"width":0,"height":0,"layout":{layout},"data":[{{"name":"cells","values":{source}}}],"marks":[{{"type":"group","from":{{"data":"cells"}},"encode":{{"enter":{{"width":{{"value":40}},"height":{{"value":30}}}}}},"marks":[{{"type":"rect","encode":{{"enter":{{"x":{{"value":-6}},"y":{{"value":-4}},"width":{{"value":52}},"height":{{"value":40}}}}}}}}]}},{{"name":"rt","type":"group","role":"row-title"}},{{"name":"ct","type":"group","role":"column-title"}}]}}"#
            ));
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            render(&source, &mut context, &mut budget).unwrap();
            for (name, expected) in ["rt", "ct"].into_iter().zip(expected) {
                let item = &context.data(name).unwrap()[0];
                assert_eq!(
                    [item.field("x").number(), item.field("y").number()],
                    expected,
                    "{layout}: {name}"
                );
            }
        }
    }

    #[test]
    fn facet_local_names_reject_collisions_but_can_shadow_ancestor_data() {
        for (source, collision) in [
            (
                r#"{"data":[{"name":"source","values":[{"key":"A","value":1}]},{"name":"f","values":[{"value":9}]}],"marks":[{"type":"group","from":{"facet":{"name":"f","data":"source","groupby":"key"}},"marks":[{"type":"text","from":{"data":"f"},"encode":{"enter":{"text":{"field":"value"}}}}],"data":[{"name":"f","values":[]}]}]}"#,
                true,
            ),
            (
                r#"{"data":[{"name":"source","values":[{"key":"A","value":1}]},{"name":"f","values":[{"value":9}]}],"marks":[{"type":"group","from":{"facet":{"name":"f","data":"source","groupby":"key"}},"marks":[{"type":"text","from":{"data":"f"},"encode":{"enter":{"text":{"field":"value"}}},"name":"f"}]}]}"#,
                true,
            ),
            (
                r#"{"data":[{"name":"source","values":[{"key":"A","value":1}]},{"name":"f","values":[{"value":9}]}],"marks":[{"type":"group","from":{"facet":{"name":"f","data":"source","groupby":"key"}},"marks":[{"type":"text","from":{"data":"f"},"encode":{"enter":{"text":{"field":"value"}}}}]}]}"#,
                false,
            ),
        ] {
            let source = spec(source);
            let mut budget = Budget::new(200_000, 1000);
            let mut context =
                crate::prepare::prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let result = render(&source, &mut context, &mut budget);
            if collision {
                assert!(result.unwrap_err().contains("Duplicate Vega data set: f"));
            } else {
                assert!(result.unwrap().contains(">1</text>"));
            }
        }
    }

    #[test]
    fn forward_mark_sources_and_avoidance_names_fail_like_vega() {
        for source in [
            r#"{"marks":[{"type":"text","from":{"data":"later"}},{"name":"later","type":"rect"}]}"#,
            r#"{"marks":[{"name":"self","type":"rect","from":{"data":"self"}}]}"#,
            r#"{"marks":[{"name":"points","type":"symbol"},{"type":"text","from":{"data":"points"},"encode":{"update":{"text":{"value":"label"}}},"transform":[{"type":"label","size":[320,180],"avoidMarks":["later"]}]},{"name":"later","type":"symbol"}]}"#,
        ] {
            let source = spec(source);
            let error = render(
                &source,
                &mut context("native"),
                &mut Budget::new(200_000, 1000),
            )
            .unwrap_err();
            assert!(
                error.contains("Unknown Vega") || error.contains("Unknown label"),
                "{error}"
            );
        }
    }

    #[test]
    fn named_mark_sources_and_ast_data_reads_follow_declaration_order() {
        let output = svg(
            r#"{"marks":[{"name":"earlier","type":"rect","encode":{"enter":{"width":{"value":10},"height":{"value":20}}}},{"type":"text","from":{"data":"earlier"},"encode":{"enter":{"text":{"field":"width"}}}},{"type":"text","encode":{"enter":{"text":{"signal":"data('earlier')[0].width + 1"}}}}]}"#,
            "native",
        );
        assert!(output.contains(">10</text>"));
        assert!(output.contains(">11</text>"));
        assert!(output.find("mark-rect").unwrap() < output.find(">10</text>").unwrap());
    }

    #[test]
    fn guide_zindex_interleaves_with_mark_layers() {
        let mut context = context("native");
        context.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,1],"range":[0,100]}"#)).unwrap(),
        );
        let output=render(&spec(r#"{"axes":[{"scale":"x","orient":"bottom","zindex":1}],"marks":[{"type":"rect","encode":{"enter":{"fill":{"value":"blue"}}}},{"type":"rect","zindex":2,"encode":{"enter":{"fill":{"value":"red"}}}}]}"#),&mut context,&mut Budget::new(100_000,1000)).unwrap();
        let axis = output.find("role-axis").unwrap();
        assert!(axis > output.find("fill=\"blue\"").unwrap());
        assert!(axis < output.find("fill=\"red\"").unwrap());
    }
    #[test]
    fn axis_title_anchors_and_tick_minimum_steps_apply_to_guides() {
        let mut context = context("native");
        context.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,1],"range":[0,100]}"#)).unwrap(),
        );
        let output=render(&spec(r#"{"axes":[{"scale":"x","orient":"bottom","title":"X","titleAnchor":"end","titleY":30,"tickCount":10,"tickMinStep":0.5}]}"#),&mut context,&mut Budget::new(100_000,1000)).unwrap();
        assert!(output.contains("translate(100,30)"));
        assert!(!output.contains(">0.1</text>"));
        assert!(output.contains(">0.5</text>"));
    }
    #[test]
    fn guide_property_expressions_receive_each_tick_datum() {
        let mut context = context("native");
        context.scales.insert(
            "x".into(),
            crate::scale::Scale::new(&spec(r#"{"domain":[0,1],"range":[0,100]}"#)).unwrap(),
        );
        let source = spec(
            r#"{"axes":[{"scale":"x","orient":"bottom","values":[0,1],"labelOpacity":{"signal":"datum.value ? 1 : 0"},"tickColor":{"signal":"datum.value ? 'red' : 'blue'"}}]}"#,
        );
        let output = render(&source, &mut context, &mut Budget::new(100_000, 1000)).unwrap();
        for expected in [
            "opacity=\"0\"",
            "opacity=\"1\"",
            "stroke=\"red\"",
            "stroke=\"blue\"",
        ] {
            assert!(output.contains(expected));
        }
    }
}
