use flate2::{write::GzEncoder, Compression};
use std::{env, fs, io::Write, path::PathBuf};

fn main() -> std::io::Result<()> {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    for name in [
        "app.js",
        "login.js",
        "style.css",
        "select.css",
        "server-monitor.js",
        "server-monitor.css",
        "model-path-picker.js",
        "index.html",
        "login.html",
    ] {
        let source = format!("web/{name}");
        println!("cargo:rerun-if-changed={source}");
        let file = fs::File::create(out.join(format!("{name}.gz")))?;
        let mut encoder = GzEncoder::new(file, Compression::best());
        encoder.write_all(&fs::read(source)?)?;
        encoder.finish()?;
    }
    Ok(())
}
