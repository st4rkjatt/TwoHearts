/** What an error may say about itself without saying anything about a person. The app does the same first. */
export function redact(text: string, max: number): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/\b([a-z][a-z0-9+.-]*):\/\/[^\s'")]+/gi, '$1://[link]')
    .replace(/\b(Bearer|token|password|secret|code|key)(["'\s:=]+)[^\s,;'")]+/gi, '$1$2[hidden]')
    .replace(/[A-Za-z0-9_-]{24,}/g, '[id]')
    .replace(/\d{5,}/g, '[number]')
    .replace(/(["'`])((?:(?!\1).)*)\1/g, (whole, mark: string, inside: string) =>
      /^[A-Za-z_$][\w$./-]{0,40}$/.test(inside) ? whole : `${mark}[text]${mark}`,
    )
    .slice(0, max);
}
