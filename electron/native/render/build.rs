use std::env;
use std::path::PathBuf;
use std::process::Command;

fn run(command: &mut Command) {
    let status = command.status().expect("Install Apple Command Line Tools");
    assert!(status.success(), "{command:?} failed with {status}");
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => panic!("Unsupported macOS architecture"),
    };
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let object = out.join("media.o");
    println!("cargo:rerun-if-changed=src/media.m");
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    run(Command::new("xcrun")
        .args([
            "--sdk",
            "macosx",
            "clang",
            "-O3",
            "-fobjc-arc",
            "-fblocks",
            "-Wall",
            "-Werror",
            "-Wno-deprecated-declarations",
            "-mmacosx-version-min=14.0",
            "-arch",
            arch,
            "-c",
            "src/media.m",
            "-o",
        ])
        .arg(&object));
    run(Command::new("ar")
        .arg("crs")
        .arg(out.join("libmedia.a"))
        .arg(&object));
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=media");
    for framework in [
        "Foundation",
        "AVFoundation",
        "CoreMedia",
        "CoreVideo",
        "CoreGraphics",
        "Metal",
        "MetalPerformanceShaders",
        "ImageIO",
        "VideoToolbox",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
