/**
 * The note a window leaves in localStorage while its settings are on the way
 * to disk. All Aura windows share that storage, so each hears the others'
 * notes come and go. They are not settings: answering one with a save of its
 * own leaves a note too, and two windows would then save for ever.
 */
export const UI_SYNC_PENDING_KEY = "l-mpv-ui-sync-pending";

/** Whether a `storage` event may mean that a setting changed (null: storage was cleared). */
export function mayChangeSettings(event: Pick<StorageEvent, "key">): boolean {
  return event.key !== UI_SYNC_PENDING_KEY;
}
