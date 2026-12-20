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
/// lines of the part already watched. `None` turns the request off; nothing
/// else in the player sends what is being watched anywhere.
///
/// The request is made only when the viewer asks for a recap and has given a
/// key for the service. See `commands/previously.rs` for what it carries.
pub const RECAP_SERVICE_URL: Option<&str> = Some("https://api.subq.ai");

/// Error codes the interface maps to a translated message.
pub const UPDATES_DISABLED: &str = "UPDATES_DISABLED";
pub const UPSCALE_DOWNLOADS_DISABLED: &str = "UPSCALE_DOWNLOADS_DISABLED";
pub const RECAP_SERVICE_OFF: &str = "RECAP_SERVICE_OFF";

/// The repository updates come from, or the "updates are off" error.
pub fn update_repo() -> Result<&'static str, String> {
    UPDATE_REPO.ok_or_else(|| UPDATES_DISABLED.to_string())
}

/// The service recaps are asked from, or the "recaps are off" error.
pub fn recap_service() -> Result<&'static str, String> {
    RECAP_SERVICE_URL.ok_or_else(|| RECAP_SERVICE_OFF.to_string())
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
    fn recaps_are_asked_from_one_encrypted_host_named_only_here() {
        assert_eq!(recap_service(), Ok("https://api.subq.ai"));
        let previously = include_str!("commands/previously.rs");
        assert_eq!(previously.matches("fork_policy::recap_service()").count(), 1);
        assert!(!previously.contains("https://"), "the recap module names a host of its own");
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
