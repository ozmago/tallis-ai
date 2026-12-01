// Semantic page identity for preventing the same completed change in one job.
// Preserve query values and fragments; only query ordering and a trailing path slash vary.
export function actionTarget(value: string): string {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return value;
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    url.searchParams.sort();
    return url.href;
  } catch { return value; }
}
