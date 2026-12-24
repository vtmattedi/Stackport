/** For a dialog's `onInteractOutside`: a click on a message in the corner is not a click outside, so it must not close the dialog. */
export function keepOpenForToast(event: { preventDefault: () => void; detail: { originalEvent: Event } }): void {
  const { target } = event.detail.originalEvent;
  if (target instanceof Element && target.closest("[data-sonner-toaster]")) event.preventDefault();
}
