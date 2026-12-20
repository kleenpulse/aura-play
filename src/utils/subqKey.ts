/**
 * The viewer's SubQ key, as far as the interface knows it: only where it
 * comes from. The key itself is handed to the backend once, to be stored in
 * the Windows credential store, and never comes back.
 */
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { subqText } from "./subqText";

export type KeyState = "unknown" | "none" | "saved" | "env";

let keyState: KeyState = "unknown";
const listeners = new Set<() => void>();

function set(next: KeyState): void {
  if (keyState === next) return;
  keyState = next;
  listeners.forEach((listener) => listener());
}

export function getSubqKeyState(): KeyState {
  return keyState;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSubqKeyState(): KeyState {
  return useSyncExternalStore(subscribe, getSubqKeyState);
}

/** Asks where the key comes from. */
export function refreshSubqKeyState(): void {
  invoke<KeyState>("subq_key_state")
    .then((state) => set(state === "saved" || state === "env" ? state : "none"))
    .catch(() => set("none"));
}

/** Stores the key. Resolves to what to tell the viewer when it could not be stored. */
export async function saveSubqKey(key: string): Promise<string | null> {
  try {
    await invoke("subq_set_key", { key });
  } catch (error) {
    const text = subqText();
    return String(error).includes("SubqKeyInvalid") ? text.keyInvalid : text.keyStoreFailed;
  }
  refreshSubqKeyState();
  return null;
}

export async function removeSubqKey(): Promise<void> {
  await invoke("subq_clear_key").catch(() => undefined);
  refreshSubqKeyState();
}
