import { notify } from "./notify";

export async function copyText(text: string, what: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); notify.success(`${what} copied.`); }
  catch (error) { notify.error(error, `${what} was not copied`); }
}
