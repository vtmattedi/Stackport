/** Preserve internal deep links without returning to Login or another origin. */
export function afterLogin(next: string | null): string {
  if (!next || !/^\/(?![/\\])[^\\\u0000-\u001f\u007f]*$/.test(next)) return "/overview";
  try {
    const base = "https://stackport.invalid";
    const url = new URL(next, base);
    if (url.origin !== base || url.pathname === "/" || url.pathname.startsWith("//")) return "/overview";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/overview";
  }
}
