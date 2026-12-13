use safe_bash_rust::Shell;

#[test]
fn bc_decimal_multiplication_preserves_coefficients_and_truncates() {
    for (input, expected) in [
        ("scale=4;1234.56*3.75/100", "46.2960\n"),
        ("scale=4;x=1234.56*3.75;x;x/100", "4629.6000\n46.2960\n"),
        ("scale=4;-1234.56*3.75/100", "-46.2960\n"),
        ("scale=4;-1234.56*-3.75/100", "46.2960\n"),
        (
            "scale=30;.12345678901234567890123456789*1.0",
            ".123456789012345678901234567890\n",
        ),
        (
            "scale=30;-.12345678901234567890123456789*1.0",
            "-.123456789012345678901234567890\n",
        ),
        ("scale=0;1.234*5.678;scale(1.234*5.678)", "7.006\n3\n"),
        ("scale=4;-1.234*5.678", "-7.0066\n"),
        ("scale=30;1.234*5.678;scale(1.234*5.678)", "7.006652\n6\n"),
        ("scale=0;x=.01*.01;x;scale(x);x==0", "0\n2\n1\n"),
        ("scale=4;-.01*.01", "-.0001\n"),
        ("scale=30;0*-1.00;scale(0*-1.00)", "0\n2\n"),
        ("scale=0;90071992547409931231*7", "630503947831869518617\n"),
        ("scale=4;1.25*2.0", "2.500\n"),
        ("scale=4;4629.6000/100", "46.2960\n"),
        (
            "scale=30;.12345678901234567890123456789+0",
            ".12345678901234567890123456789\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("printf %s '{input}\n' | bc")).unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge, "{input}");
    }
}
