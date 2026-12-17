// Replaces Tauri's `invoke` for a test file and keeps the rest of the module.
// Bun's mock.module lasts for the whole run, not one file: a stub that only
// has `invoke` breaks every later file that loads the real API, because
// @tauri-apps/api/window (through dpi.js) imports other names from core.
import { mock } from "bun:test";
import * as core from "@tauri-apps/api/core";

type Invoke = (command: string, args?: any) => Promise<unknown>;

const real = { ...core };

export function stubInvoke(invoke: Invoke): void {
  mock.module("@tauri-apps/api/core", () => ({ ...real, invoke }));
}
