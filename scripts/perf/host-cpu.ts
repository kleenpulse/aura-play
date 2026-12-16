// CPU seconds of one Windows process (kernel + user), read with
// GetProcessTimes through Bun's FFI, so reading it costs almost nothing.
import { dlopen, FFIType } from "bun:ffi";

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: [FFIType.u32, FFIType.bool, FFIType.u32], returns: FFIType.ptr },
  GetProcessTimes: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.bool },
  CloseHandle: { args: [FFIType.ptr], returns: FFIType.bool },
});

export function processCpuSeconds(pid: number): number {
  const handle = kernel32.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!handle) throw new Error(`cannot open process ${pid}`);
  try {
    const times = new BigUint64Array(4); // creation, exit, kernel, user (100 ns units)
    const at = (i: number) => times.subarray(i, i + 1);
    if (!kernel32.symbols.GetProcessTimes(handle, at(0), at(1), at(2), at(3))) throw new Error(`GetProcessTimes failed for ${pid}`);
    return Number(times[2] + times[3]) / 1e7;
  } finally {
    kernel32.symbols.CloseHandle(handle);
  }
}

/** The parent of a process: WebView2's browser process is a child of Aura.exe. */
export async function parentPid(pid: number): Promise<number> {
  const out = await Bun.$`powershell -NoProfile -Command ${`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`}`.text();
  const parent = Number(out.trim());
  if (!Number.isInteger(parent) || parent <= 0) throw new Error(`no parent for process ${pid}`);
  return parent;
}
