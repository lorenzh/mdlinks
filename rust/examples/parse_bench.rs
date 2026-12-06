//! Parser throughput without process start or file system work: reads every
//! `*.md` file under a folder into memory, then parses them all repeatedly
//! for about `seconds`. Prints `files bytes passes seconds links`.

use std::path::Path;
use std::time::Instant;

fn collect(folder: &Path, texts: &mut Vec<String>) {
    for entry in std::fs::read_dir(folder).expect("readable folder").flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(&path, texts);
        } else if path.extension().is_some_and(|extension| extension == "md") {
            texts.push(String::from_utf8_lossy(&std::fs::read(&path).expect("readable file")).into_owned());
        }
    }
}

fn main() {
    let mut args = std::env::args().skip(1);
    let folder = args.next().expect("folder");
    let seconds: f64 = args.next().map_or(3.0, |text| text.parse().expect("seconds"));
    let mut texts = Vec::new();
    collect(Path::new(&folder), &mut texts);
    let bytes: usize = texts.iter().map(String::len).sum();

    let pass = |texts: &[String]| -> usize {
        texts.iter().map(|text| mdlinks::parse_markdown(text).links.len()).sum()
    };
    pass(&texts); // warm-up
    let start = Instant::now();
    let mut passes = 0;
    let mut links = 0;
    while start.elapsed().as_secs_f64() < seconds {
        links = pass(&texts);
        passes += 1;
    }
    println!("{} {} {} {} {}", texts.len(), bytes, passes, start.elapsed().as_secs_f64(), links);
}
