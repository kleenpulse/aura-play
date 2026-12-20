//! Switches for the two upstream features that download code and run it, and
//! for the one request that sends something out.
//! Each feature reads its switch at every entry point, so changing one here is
//! the only change needed.

/// GitHub repository (`owner/name`) whose releases the self-updater may
/// install. `None` turns the updater off: it makes no request, stages
/// nothing and never runs the apply script.
///
/// Set this only to a repository whose releases you control. The updater
/// trusts a `checksums.json` published in the same release as the files it
/// replaces, so whoever can publish there can replace this executable.
///
/// The updater still looks for a release asset named `l-mpv.exe`, upstream's
/// name. This fork's release workflow publishes `Aura.exe`, so make the two
/// agree before setting a repository here.
pub const UPDATE_REPO: Option<&str> = None;

/// Whether the AI-upscale runtime (AnimeJaNai bridge, TensorRT, DirectML,
/// the FP16 converter) may be downloaded. The tools inside are executed, so
/// every archive must match the size and sha256 pinned in
/// [`INFERENCE_SOURCES`], which is compiled into this executable; nothing
/// fetched at run time can change what is accepted.
pub const UPSCALE_RUNTIME_DOWNLOADS: bool = true;

/// Where the upscale runtime archives are downloaded from: this fork's mirror
/// of upstream's `inference-v1` release.
pub const INFERENCE_RELEASE_URL: &str =
    "https://github.com/kleenpulse/aura-play/releases/download/inference-v1";

/// The reviewed `dependency-sources.json` of the `inference-v1` release: the
/// versions it was built from and the size and sha256 of every archive.
/// Replacing a file on the release cannot change these pins; publishing new
/// archives means committing a new copy of this file.
pub const INFERENCE_SOURCES: &str = include_str!("../../scripts/inference-v1-sources.json");

/// The one outside service a film's text may be sent to: the language model
/// behind Previously, which picks the moments of a recap from the subtitle
/// lines of the part already watched, and behind Ask the film, which answers
/// a viewer's question from those lines. `None` turns both off; nothing else
/// in the player sends what is being watched anywhere.
///
/// A request is made only when the viewer asks for a recap or an answer and
/// has given a key for the service. See `commands/subq.rs` for what it
/// carries; that module is the only one that makes it.
pub const LANGUAGE_MODEL_URL: Option<&str> = Some("https://api.subq.ai");

/// Error codes the interface maps to a translated message.
pub const UPDATES_DISABLED: &str = "UPDATES_DISABLED";
pub const UPSCALE_DOWNLOADS_DISABLED: &str = "UPSCALE_DOWNLOADS_DISABLED";
pub const LANGUAGE_MODEL_OFF: &str = "LANGUAGE_MODEL_OFF";

/// The repository updates come from, or the "updates are off" error.
pub fn update_repo() -> Result<&'static str, String> {
    UPDATE_REPO.ok_or_else(|| UPDATES_DISABLED.to_string())
}

/// The service the language model is asked at, or the "switched off in this build" error.
pub fn language_model() -> Result<&'static str, String> {
    LANGUAGE_MODEL_URL.ok_or_else(|| LANGUAGE_MODEL_OFF.to_string())
}

/// Download URL of one archive on the inference release.
pub fn inference_asset_url(name: &str) -> String {
    format!("{INFERENCE_RELEASE_URL}/{name}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources() -> serde_json::Value {
        serde_json::from_str(INFERENCE_SOURCES.trim_start_matches('\u{feff}')).unwrap()
    }

    fn pins() -> serde_json::Value {
        serde_json::from_str(include_str!("../../scripts/animejanai-dependencies.json")).unwrap()
    }

    #[test]
    fn compiled_manifest_passes_the_download_contract() {
        crate::upscale::compatibility::verify_download_contract(&sources()).unwrap();
    }

    #[test]
    fn compiled_manifest_pins_every_archive_the_downloader_fetches() {
        let pins = pins();
        let mut names = vec![
            "aji-windows-x64.zip".to_string(),
            "component-trt-runtime.7z".to_string(),
            "l-mpv_convert_fp16.zip".to_string(),
            format!(
                "microsoft.ml.onnxruntime.directml.{}.nupkg",
                pins["onnxruntime_directml"].as_str().unwrap()
            ),
            format!("microsoft.ai.directml.{}.nupkg", pins["directml"].as_str().unwrap()),
        ];
        for arch in pins["architectures"].as_array().unwrap() {
            names.push(format!("component-trt-{}.7z", arch.as_str().unwrap()));
        }
        let sources = sources();
        for name in &names {
            let entry = &sources["archives"][name];
            let sha = entry["sha256"].as_str().unwrap_or_else(|| panic!("{name} has no sha256 pin"));
            assert_eq!(sha.len(), 64, "{name}");
            assert!(entry["size"].as_u64().is_some_and(|n| n > 0), "{name} has no size pin");
        }
    }

    #[test]
    fn a_films_text_goes_to_one_encrypted_host_named_only_here() {
        assert_eq!(language_model(), Ok("https://api.subq.ai"));
        // One module asks for the host, once, and makes the request.
        let subq = include_str!("commands/subq.rs");
        assert_eq!(subq.matches("fork_policy::language_model()").count(), 1);
        assert!(!subq.contains("https://"), "the request module names a host of its own");
        // The features that use it have no way out of their own.
        for (name, source) in [
            ("previously.rs", include_str!("commands/previously.rs")),
            ("ask_film.rs", include_str!("commands/ask_film.rs")),
        ] {
            assert!(!source.contains("https://"), "{name} names a host of its own");
            assert!(!source.contains("reqwest"), "{name} makes a request of its own");
            assert!(!source.contains("fork_policy"), "{name} reads the policy itself");
            assert_eq!(source.matches("subq::service()").count(), 1, "{name}");
        }
    }

    #[test]
    fn archives_come_from_this_fork() {
        assert_eq!(
            inference_asset_url("component-trt-sm75.7z"),
            "https://github.com/kleenpulse/aura-play/releases/download/inference-v1/component-trt-sm75.7z"
        );
        let downloader = include_str!("upscale/downloader.rs");
        assert!(!downloader.contains("Menely/L-MPV"), "the downloader still names upstream's release");
    }
}
