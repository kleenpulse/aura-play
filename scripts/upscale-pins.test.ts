// The upscale filter is compiled into libmpv, so the libmpv the build bundles
// and the runtime the player downloads are one set. A libmpv from anywhere else
// plays video as usual and refuses the filter ("'animejanai' isn't supported").
import { expect, test } from "bun:test";
import set from "./animejanai-dependencies.json";
import { BINARY_PINS } from "./binary-pins";
import runtime from "./inference-v1-sources.json";

const libmpv = BINARY_PINS.find((pin) => pin.as === "libmpv-2.dll");

test("the bundled libmpv is the build that has the upscale filter", () => {
  expect(libmpv?.archive.url).toBe(
    `https://github.com/the-database/mpv-winbuild/releases/download/${set.mpv_release}/${set.mpv_asset}`,
  );
});

test("the downloaded runtime was made for the bundled libmpv", () => {
  expect(runtime.libmpv).toBe(libmpv?.archive.url as string);
});
