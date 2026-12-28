const key = (jobId: string) => `tunabot.next-request.${jobId}`;

/** Text that another screen left ready in a job's message field. It is only sent when the user sends it. */
export function readNextRequest(jobId: string): string {
  try {
    return window.sessionStorage.getItem(key(jobId)) ?? "";
  } catch {
    return "";
  }
}

export function writeNextRequest(jobId: string, text: string | null): void {
  try {
    if (text) window.sessionStorage.setItem(key(jobId), text);
    else window.sessionStorage.removeItem(key(jobId));
  } catch {}
}
