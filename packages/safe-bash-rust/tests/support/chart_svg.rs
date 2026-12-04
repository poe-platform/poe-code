// Axis identity is authored metadata, not paint. Normalize only this attribute
// when comparing a newly authored chart with another producer's fixture.
pub fn axis_ids(svg: &str) -> String {
    let mut identities = Vec::new();
    let mut output = String::new();
    let mut rest = svg;
    const PREFIX: &str = " data-axis-line=\"";
    while let Some(start) = rest.find(PREFIX) {
        let end = start + PREFIX.len();
        output.push_str(&rest[..end]);
        rest = &rest[end..];
        let end = rest.find('"').expect("SVG axis identifier");
        let id = &rest[..end];
        let index = identities.iter().position(|value| *value == id).unwrap_or_else(|| {
            identities.push(id); identities.len() - 1
        });
        output.push_str(&(index + 1).to_string());
        rest = &rest[end..];
    }
    output.push_str(rest);
    output
}
