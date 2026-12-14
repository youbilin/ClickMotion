const COMMANDS: &[&str] = &[
    "capture_ping",
    "capture_get_config",
    "capture_set_config",
    "capture_pick_workspace_dir",
    "capture_open_workspace_folder",
    "capture_list_targets",
    "capture_open_selector",
    "capture_cancel_selector",
    "capture_confirm_target",
    "capture_start",
    "capture_pause",
    "capture_resume",
    "capture_retake",
    "capture_stop",
    "capture_get_status",
    "capture_start_hud_drag",
    "capture_start_teleprompter_drag",
    "capture_teleprompter_show",
    "capture_teleprompter_hide",
    "capture_teleprompter_state",
    "capture_load_shotlist",
    "capture_pick_shotlist_file",
    "capture_pick_cvcap_dir",
    "capture_approve_shot",
    "capture_reject_shot",
    "capture_list_recent",
    "capture_open_package",
    "capture_save_edit",
    "capture_asr_status",
    "capture_download_asr_model",
    "capture_transcribe_audio",
    "capture_auto_trim_silences",
    "capture_preview_frame",
    "capture_close_preview",
    "capture_recluster_zooms",
    "capture_export_mp4",
    "capture_export_gif",
    "capture_handoff_cvcap",
    "capture_reveal_path",
    "capture_quit_app",
];

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        // Cargo runs tests in deps/. Windows looks there, then in System32
        // before PATH, where an incompatible system ONNX runtime may win.
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        // Cargo can nest the hash under the package name or join both
        // into one directory. Both layouts share <profile>/build/.
        let profile = out
            .ancestors()
            .find(|dir| dir.file_name().is_some_and(|name| name == "build"))
            .and_then(std::path::Path::parent)
            .expect("Expected Cargo profile directory above build/");
        // A restored Cargo cache can retain the extracted libraries but omit
        // the profile-level DLLs. Use the exact same pinned archive as sys.
        let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
            Ok("x86_64") => "x64",
            Ok("aarch64") => "arm64",
            _ => panic!("Unsupported Windows speech runtime architecture"),
        };
        println!("cargo:rerun-if-env-changed=SHERPA_ONNX_LIB_DIR");
        let lib = std::env::var_os("SHERPA_ONNX_LIB_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                profile
                    .parent()
                    .unwrap()
                    .join("sherpa-onnx-prebuilt")
                    .join(format!(
                        "sherpa-onnx-v2.0.4-win-{arch}-shared-MT-Release-lib"
                    ))
                    .join("lib")
            });
        std::fs::create_dir_all(profile.join("deps")).unwrap();
        for name in [
            "onnxruntime.dll",
            "sherpa-onnx-c-api.dll",
            "onnxruntime_providers_shared.dll",
        ] {
            let src = if lib.join(name).is_file() {
                lib.join(name)
            } else {
                profile.join(name)
            };
            println!("cargo:rerun-if-changed={}", src.display());
            let bytes = std::fs::read(&src).unwrap_or_else(|err| {
                panic!(
                    "Missing {} ({err}), also checked {}",
                    src.display(),
                    lib.display()
                )
            });
            for dest in [profile.join(name), profile.join("deps").join(name)] {
                if dest != src && std::fs::read(&dest).as_deref().ok() != Some(bytes.as_slice()) {
                    std::fs::copy(&src, dest).expect("Failed to stage sherpa runtime");
                }
            }
        }
    }
    // Rust's self-contained GNU runtime uses SEH. Some MinGW C++ toolchains
    // use SJLJ instead and require their own unwinder for Signalsmith.
    if std::env::var("TARGET").is_ok_and(|t| t.ends_with("windows-gnu")) {
        let cxx = std::env::var_os("CXX").unwrap_or_else(|| "g++".into());
        for name in ["libstdc++.dll.a", "libgcc_s.a"] {
            if let Ok(out) = std::process::Command::new(&cxx)
                .arg(format!("-print-file-name={name}"))
                .output()
            {
                let path = String::from_utf8_lossy(&out.stdout);
                if std::path::Path::new(path.trim()).is_file() {
                    println!("cargo:rustc-link-arg={}", path.trim());
                }
            }
        }
    }
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("Failed to build ClickCapture command permissions");
}
