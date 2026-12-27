/**
 * Which window a file opened from Windows lands in. The choice lives in Rust
 * (instances.rs, `config/settings.json`), which reads it on every launch.
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type OpenIn = "when-busy" | "same-window" | "always";

export const OPEN_IN_MODES: OpenIn[] = ["when-busy", "same-window", "always"];
export const DEFAULT_OPEN_IN: OpenIn = "when-busy";

/** The current choice and its setter; a choice that cannot be saved is put back. */
export function useOpenIn(): [OpenIn, (next: OpenIn) => void] {
  const [mode, setMode] = useState<OpenIn>(DEFAULT_OPEN_IN);
  useEffect(() => {
    let live = true;
    invoke<OpenIn>("get_open_in")
      .then((saved) => live && setMode(saved))
      .catch((error) => console.error("Open in:", error));
    return () => {
      live = false;
    };
  }, []);
  const choose = (next: OpenIn) => {
    setMode(next);
    invoke("set_open_in", { mode: next }).catch((error) => {
      setMode(mode);
      console.error("Open in:", error);
    });
  };
  return [mode, choose];
}
