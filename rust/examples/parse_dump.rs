//! Prints what the parser finds in each file given as an argument, one JSON
//! line per file. `scripts/compare.mjs` compares this with the JavaScript
//! parser.

use std::io::Write;

fn json_string(text: &str) -> String {
    let report = mdlinks::json_error(text, "");
    let start = report.find("\"code\": ").expect("code key") + 8;
    let end = report.find(",\n    \"message\"").expect("message key");
    report[start..end].to_owned()
}

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for file in std::env::args().skip(1) {
        let bytes = std::fs::read(&file).expect("readable file");
        let parsed = mdlinks::parse_markdown(&String::from_utf8_lossy(&bytes));
        let links: Vec<String> = parsed
            .links
            .iter()
            .map(|link| format!("[{},{},{}]", json_string(&link.destination), link.line, link.column))
            .collect();
        let mut anchors: Vec<&String> = parsed.anchors.iter().collect();
        anchors.sort();
        let anchors: Vec<String> = anchors.into_iter().map(|anchor| json_string(anchor)).collect();
        writeln!(out, "{{\"links\":[{}],\"anchors\":[{}]}}", links.join(","), anchors.join(",")).unwrap();
    }
}
