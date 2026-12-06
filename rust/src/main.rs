use std::io::{self, BufWriter, Write};

fn main() {
    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let mut stdout = BufWriter::new(io::stdout().lock());
    let mut stderr = BufWriter::new(io::stderr().lock());
    let code = mdlinks::run(&args, &mut stdout, &mut stderr);
    let _ = stderr.flush();
    // In JSON mode `run` has already flushed and judged the write.
    let _ = stdout.flush();
    std::process::exit(code);
}
