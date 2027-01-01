/*
 * The three native binaries the build bundles (see `bundle.resources` in
 * src-tauri/tauri.conf.json). None of them is kept in git. Each is pinned
 * twice: the archive it is published in, and the one file taken out of it.
 * `scripts/fetch-binaries.ts` refuses anything that does not match.
 *
 * To move a pin: download the new archive, check it against the publisher's
 * own digest, then run `bun scripts/fetch-binaries.ts --print <archive>` and
 * paste the numbers here in one commit.
 *
 * libmpv must be the build named in scripts/animejanai-dependencies.json: the
 * upscale filter is compiled into it, and the downloaded upscale runtime only
 * works with that build (scripts/upscale-pins.test.ts). If its archive URL is
 * ever gone the file hash still holds: pass a folder that has a saved copy
 * with `--from <dir>`.
 */

export type PinnedBinary = {
  /** Name the build expects in src-tauri/binaries/. */
  as: string;
  /** What it is and under which licence it is distributed. */
  what: string;
  licence: string;
  archive: {
    url: string;
    size: number;
    sha256: string;
  };
  file: {
    /** Path inside the archive. */
    path: string;
    size: number;
    sha256: string;
  };
};

export const BINARY_PINS: readonly PinnedBinary[] = [
  {
    as: "libmpv-2.dll",
    what: "libmpv with the vf_animejanai upscale filter, mpv git 484611bce0 (the-database/mpv-winbuild)",
    licence: "GPL-3.0-or-later",
    archive: {
      url: "https://github.com/the-database/mpv-winbuild/releases/download/2026-11-09-484611bce0/mpv-dev-x86_64-20261109-git-484611bce0.7z",
      size: 33_056_745,
      sha256: "cd6acd8eb8a78dfad66a55ff2b1bbb2474b77b945311b3919824c3ef83ce6490",
    },
    file: {
      path: "libmpv-2.dll",
      size: 122_912_768,
      sha256: "60aaf55b0a152d30ff6d32787a1aed4546c74bd14bc04d13609e4c18ccadce71",
    },
  },
  {
    as: "ffmpeg.exe",
    what: "FFmpeg n9.0.2-39-g7adfbe40dc (BtbN/FFmpeg-Builds, win64 LGPL static build)",
    licence: "LGPL-3.0-or-later",
    archive: {
      url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-10-31-12-59/ffmpeg-n9.0.2-39-g7adfbe40dc-win64-lgpl-9.0.zip",
      size: 168_715_328,
      sha256: "9d37c564e0d01c18cde184a079fa6ef04d7d2783ada41da81d04165cc8f1a650",
    },
    file: {
      path: "ffmpeg-n9.0.2-39-g7adfbe40dc-win64-lgpl-9.0/bin/ffmpeg.exe",
      size: 132_190_720,
      sha256: "d03c858a130cae1382902925d9f46eb15d7de42e025d34cc29b7ddca6cfb4c62",
    },
  },
  {
    as: "mediainfo.dll",
    what: "MediaInfoLib 26.10 (MediaArea, Windows x64 DLL)",
    licence: "BSD-2-Clause",
    archive: {
      url: "https://mediaarea.net/download/binary/libmediainfo0/26.10/MediaInfo_DLL_26.10_Windows_x64_WithoutInstaller.7z",
      size: 2_978_716,
      sha256: "ad8386bbc995f5d0199295077b7e8d13d754628d8f6b2199016adc57abecdcf9",
    },
    file: {
      path: "MediaInfo.dll",
      size: 8_564_120,
      sha256: "8aa4687977e8624dc78504d83c51bec9fc6ca6a1df01444fb51d0b61f4c8b29c",
    },
  },
];
