/**
 * Keeps the blur of a surface's cards alive after the surface has faded in.
 *
 * While a surface fades, its opacity cuts its cards off from the page behind
 * it, so their `backdrop-filter` has nothing to blur. The blur should come back
 * at opacity 1, but Chromium's compositor can miss that last step of the fade
 * and keep the cards cut off until something else makes it look again: the
 * dialog then stands there see-through and sharp.
 *
 * `will-change: opacity` cuts the cards off in the same way, so holding it for
 * the length of the fade changes nothing to look at, and dropping it at the end
 * is a change the compositor does not miss.
 */
export function holdBackdropScope(element: HTMLElement | null): void {
  // A surface that is already fully shown has its blur; holding would take it away.
  if (element && Number(getComputedStyle(element).opacity) < 1) element.style.willChange = "opacity";
}

export function releaseBackdropScope(element: HTMLElement | null): void {
  element?.style.removeProperty("will-change");
}
