// Two windows share localStorage: one's "saving" note must not make the other save (src/theme/syncMarker.ts).
import { describe, expect, test } from "bun:test";
import { mayChangeSettings, UI_SYNC_PENDING_KEY } from "../src/theme/syncMarker";

describe("settings sync between windows", () => {
  test("a saving note is not a changed setting", () => {
    expect(mayChangeSettings({ key: UI_SYNC_PENDING_KEY })).toBe(false);
  });

  test("a real setting, or a cleared storage, is", () => {
    expect(mayChangeSettings({ key: "l-mpv-player-theme" })).toBe(true);
    expect(mayChangeSettings({ key: null })).toBe(true);
  });

  // Applying the settings announces them, and that is saved too: both listeners must ask.
  test("neither listener answers a storage event without asking", async () => {
    for (const file of ["theme/settingsSync.ts", "main.tsx"]) {
      const source = await Bun.file(new URL(`../src/${file}`, import.meta.url)).text();
      expect(source.match(/window\.addEventListener\("storage", \w+\)/g)).toEqual(['window.addEventListener("storage", handleStorage)']);
      expect(source).toMatch(/const handleStorage = \(event: StorageEvent\) => \{\s+if \(mayChangeSettings\(event\)\)/);
    }
  });
});
