/**
 * The project whose run is being watched in the deploy panel. The panel shows everything a toast
 * would, so toasts for that project wait until the panel is closed.
 */
let followed: number | null = null;
const listeners = new Set<(projectId: number | null) => void>();

export function followRun(projectId: number | null): void {
  if (followed === projectId) return;
  followed = projectId;
  for (const listener of listeners) listener(projectId);
}

export function followedRun(): number | null {
  return followed;
}

export function onFollowedRunChange(listener: (projectId: number | null) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
