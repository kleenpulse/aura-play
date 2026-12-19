import { describe, expect, test } from "bun:test";
import { en } from "../src/i18n/locales/en";
import { ru } from "../src/i18n/locales/ru";
import { STRAY_TEXT, timeFormatName } from "../src/utils/strayText";
import { TIME_FORMAT_OPTIONS } from "../src/utils/timeFormatUtils";

const cyrillic = /[\u0400-\u04FF]/;

describe("words upstream left in Russian", () => {
  test("both languages carry the same entries, none empty", () => {
    expect(Object.keys(STRAY_TEXT.en).sort()).toEqual(Object.keys(STRAY_TEXT.ru).sort());
    for (const text of [...Object.values(STRAY_TEXT.en), ...Object.values(STRAY_TEXT.ru)]) {
      expect(text.length).toBeGreaterThan(0);
    }
  });

  test("the English entries hold no Russian", () => {
    for (const text of Object.values(STRAY_TEXT.en)) expect(cyrillic.test(text)).toBe(false);
  });

  test("every time format has an English name, not the table's Russian label", () => {
    for (const option of TIME_FORMAT_OPTIONS) {
      const name = timeFormatName(en, option.id, option.label);
      expect(cyrillic.test(name)).toBe(false);
      expect(name).not.toBe(option.id);
    }
  });

  test("the Russian interface still gets Russian names", () => {
    for (const option of TIME_FORMAT_OPTIONS) {
      expect(cyrillic.test(timeFormatName(ru, option.id, option.label))).toBe(true);
    }
  });
});
