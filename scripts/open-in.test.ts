// The "files opened from Windows" setting (src/utils/openIn.ts) is worded for every choice in both languages.
import { describe, expect, test } from "bun:test";
import { DEFAULT_OPEN_IN, OPEN_IN_MODES } from "../src/utils/openIn";

describe("files opened from Windows", () => {
  test("a playing file keeps its window by default", () => {
    expect(DEFAULT_OPEN_IN).toBe("when-busy");
  });

  test("every choice has a name and a hint in English and Russian", async () => {
    const text = await Bun.file(new URL("../src/utils/openInText.ts", import.meta.url)).text();
    const blocks = [text.slice(text.indexOf("  en: {"), text.indexOf("  ru: {")), text.slice(text.indexOf("  ru: {"))];
    for (const block of blocks) {
      for (const mode of OPEN_IN_MODES) {
        expect(block.match(new RegExp(`"${mode}": "[^"]+"`, "g"))).toHaveLength(2);
      }
    }
  });
});
