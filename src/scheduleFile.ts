import { watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { dirname, basename } from "node:path";

export interface WatchHandle {
  /** `false` when the directory did not exist and no watcher could be created. */
  readonly active?: boolean;
  readonly close: () => void;
}

/**
 * Watch the directory containing `filePath` and call `onChange` when the file
 * is created, changed, renamed or removed. Debounced by `debounceMs`.
 * Watching the directory catches atomic saves on Windows and Linux.
 */
export function watchFile(
  filePath: string,
  onChange: () => void,
  debounceMs = 500,
  watchImpl: typeof watch = watch,
): WatchHandle {
  const directory = dirname(filePath);
  const name = basename(filePath);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let watcher: FSWatcher | undefined;
  let active = false;
  const schedule = () => {
    if (closed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!closed) onChange();
    }, debounceMs);
  };
  try {
    watcher = watchImpl(directory, (_event, filename) => {
      if (!filename || filename === name) schedule();
    });
    watcher.on("error", () => {
      // Keep the watcher silent: heartbeat reload is the fallback.
    });
    active = true;
  } catch {
    // Directory may not exist yet; the heartbeat reload picks the file up later
    // and the engine retries the watcher on the next refresh.
  }
  return {
    active,
    close: () => {
      closed = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      watcher?.close();
      watcher = undefined;
    },
  };
}