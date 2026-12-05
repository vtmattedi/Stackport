/** Return false to keep a selection copy out of xterm's PTY input. */
export function handleTerminalSelectionCopy(
  event: { type: string; key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean; preventDefault(): void; stopPropagation(): void },
  getSelection: () => string,
  copy: (value: string) => Promise<void>,
  onError: (error: unknown) => void,
): boolean {
  if (event.type !== "keydown" || event.key.toLowerCase() !== "c" || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return true;
  const selection = getSelection();
  if (!selection) return true;
  event.preventDefault();
  event.stopPropagation();
  void copy(selection).catch(onError);
  return false;
}
