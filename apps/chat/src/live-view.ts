// phone-live-screen (decision 56): on a touch screen the pane opens the cell's screencast view (cast.html) with the same
// single-use link the cell gave for its VNC view: the tab then lays out at the phone's own size, a tap on a text field
// opens the phone's keyboard, and fingers scroll and zoom. A computer keeps the view the cell chose.
export const TOUCH_QUERY = "(pointer: coarse)";

export function liveViewUrl(url: string, touch: boolean): string {
  if (!touch) return url;
  return url.replace(/^(\/live\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\/)vnc\.html$/, "$1cast.html");
}
