// Settings keeps one size while its tabs and sections change
// (src/styles/aura/settings-steady.css), and the lists of its selects are
// drawn above its scrim (src/styles/ui/select.css). Both are plain CSS, so
// these tests read the stylesheets.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const steady = read("src/styles/aura/settings-steady.css");
const select = read("src/styles/ui/select.css");
const tokens = read("src/styles/tokens/variables.css");
const index = read("src/index.css");

function token(name: string): number {
  const match = tokens.match(new RegExp(`${name}:\\s*(\\d+)`));
  if (!match) throw new Error(`${name} is not declared in variables.css`);
  return Number(match[1]);
}

describe("Settings keeps its size", () => {
  test("the dialog's height comes from the window, not from its content", () => {
    const rule = steady.match(/\.settings-modal-overlay > \.modal--settings\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    const height = rule![1].match(/height:\s*([^;]+);/)?.[1] ?? "";
    expect(height).toContain("100%");
    expect(height).toContain("vh");
    expect(height).toContain("!important");
    expect(height).not.toContain("auto");
  });

  test("the height follows the interface zoom", () => {
    // The page is zoomed by --ui-scale, and a vh is not: without the division
    // a zoomed-in dialog would be taller than the window.
    expect(steady).toMatch(/vh\s*\/\s*var\(--ui-scale/);
  });

  test("the rule sits in a cascade layer, so it answers upstream's !important", () => {
    expect(steady).toMatch(/@layer\s+aura-settings-steady\s*\{/);
  });

  test("the stylesheet is imported", () => {
    expect(index).toContain('@import "./styles/aura/settings-steady.css";');
  });
});

describe("select lists inside Settings", () => {
  test("the list is drawn above the Settings scrim", () => {
    const rule = select.match(/\.ui-select__content\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    const value = rule![1].match(/z-index:\s*([^;]+);/)?.[1].trim() ?? "";
    const level = value.match(/^var\((--z-[a-z-]+)\)$/);
    expect(level).not.toBeNull();
    expect(token(level![1])).toBeGreaterThan(token("--z-modal"));
  });
});
