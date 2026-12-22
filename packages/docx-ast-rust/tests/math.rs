use document_ast_rust::cooperate::block_on;

#[test]
fn writes_structured_scripts_fractions_and_radicals_with_xml_escaping() {
    let xml = block_on(docx_ast_rust::math::write(
        r"\frac{x_i^2}{\sqrt{α}} < 2 \& 3",
        false,
    ))
    .unwrap();
    for marker in ["<m:f>", "<m:sSubSup>", "<m:rad>", "α", "&lt;", "&amp;"] {
        assert!(xml.contains(marker), "missing {marker}: {xml}");
    }
    assert!(!xml.contains("<m:oMathPara>"));
}

#[test]
fn rejects_incomplete_unsupported_and_excessively_nested_tex() {
    for source in [
        "{x",
        "x}",
        "x_",
        "x__1",
        r"\unknown",
        r"\frac{x}",
        &format!("{}x{}", "{".repeat(70), "}".repeat(70)),
    ] {
        assert!(
            block_on(docx_ast_rust::math::write(source, false)).is_err(),
            "{source}"
        );
    }
}

#[test]
fn sum_scripts_preserve_limits_and_operand() {
    let xml = block_on(docx_ast_rust::math::write(r"\sum_{i=1}^n i", true)).unwrap();
    assert!(xml.starts_with("<m:oMathPara><m:oMath><m:nary>"));
    assert!(xml.contains(
        "<m:sub><m:r><m:t>i</m:t></m:r><m:r><m:t>=</m:t></m:r><m:r><m:t>1</m:t></m:r></m:sub>"
    ));
    assert!(xml.contains("<m:sup><m:r><m:t>n</m:t></m:r></m:sup>"));
    assert!(xml.contains("<m:e><m:r><m:t>i</m:t></m:r></m:e>"));
}

#[test]
fn writes_fenced_matrix_rows_and_cells() {
    let xml = block_on(docx_ast_rust::math::write(
        r"A = \left(\begin{matrix}α & β \\ γ & δ\end{matrix}\right)",
        true,
    ))
    .unwrap();
    assert!(xml.contains("<m:dPr><m:begChr m:val=\"(\"/><m:endChr m:val=\")\"/></m:dPr>"));
    assert!(xml.contains(concat!(
        "<m:m><m:mr><m:e><m:r><m:t>α</m:t></m:r></m:e>",
        "<m:e><m:r><m:t>β</m:t></m:r></m:e></m:mr>",
        "<m:mr><m:e><m:r><m:t>γ</m:t></m:r></m:e>",
        "<m:e><m:r><m:t>δ</m:t></m:r></m:e></m:mr></m:m>"
    )));
    assert!(xml.ends_with("</m:e></m:d></m:oMath></m:oMathPara>"));
}

#[test]
fn rejects_malformed_matrices_and_fences() {
    for source in [
        r"\begin{matrix}a & b \\ c\end{matrix}",
        r"\begin{matrix}a",
        r"\begin{matrix}a\end{pmatrix}",
        r"\begin{array}{cc}a & b\end{array}",
        r"\left(x",
        r"\right)",
        r"\left\unknown x\right)",
        r"a & b",
        r"a \\ b",
        r"{a & b}",
    ] {
        assert!(
            block_on(docx_ast_rust::math::write(source, false)).is_err(),
            "{source}"
        );
    }
}

#[test]
fn matrix_cells_retain_nested_math_and_empty_positions() {
    let xml = block_on(docx_ast_rust::math::write(
        r"\left[\begin{matrix}\frac{x_i}{\sqrt{y}} & \begin{matrix}a\\b\end{matrix} \\ \& & \end{matrix}\right]", false,
    )).unwrap();
    assert!(xml.contains("<m:e><m:f><m:num><m:sSub>"));
    assert!(xml.contains("<m:den><m:rad>"));
    assert!(xml.contains("<m:e><m:m><m:mr>"));
    assert!(xml.contains("<m:mr><m:e><m:r><m:t>&amp;</m:t></m:r></m:e><m:e></m:e></m:mr>"));
}
