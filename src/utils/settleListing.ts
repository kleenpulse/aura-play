/**
 * The second, thorough look at a page whose folders the backend had to guess
 * about.
 *
 * A folder with nothing to play is left out of the library. To be sure of that
 * can take longer than a page may wait: for a very big folder, or for files
 * that are a film or code and have to be opened to tell. The page then shows
 * the backend's guess at once and asks again; nothing waits for that answer.
 */

/**
 * Asks again when `listing` came with a guess, and shows the answer unless the
 * page is no longer `wanted` by then. If the second look fails, the guess stays.
 */
export async function settleListing<T>(
  listing: { unsure: boolean },
  lookAgain: () => Promise<T>,
  show: (settled: T) => void,
  wanted: () => boolean,
): Promise<void> {
  if (!listing.unsure) return;
  const settled = await lookAgain().catch(() => null);
  if (settled !== null && wanted()) show(settled);
}
