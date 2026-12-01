// lane phone-calls: the call routes (no imports, so the chat's mock serves the same ones). Customer routes, under
// /chat/ (both front doors already pass it): GET /chat/calls (the live line and the latest calls), GET
// /chat/calls/<attemptId> (one call's transcript), POST /chat/calls/<attemptId>/end (End call).
// `calls`: the cell's PhoneCalls (view, transcript, end), or null when the cell has no call adapter.
const CALLS = /^\/chat\/calls(?:\/(a-[A-Za-z0-9][A-Za-z0-9._-]{0,127})(\/end)?)?$/;
export const isCallsRoute = (pathname) => CALLS.test(pathname);
export async function callsRoute(request, response, url, { calls, sendJson }) {
  const m = CALLS.exec(url.pathname);
  if (!m[1]) {
    if (request.method !== "GET") { sendJson(response, 405, { error: "GET only" }); return; }
    sendJson(response, 200, { calls: calls ? calls.view() : [] });
    return;
  }
  if (!calls) { sendJson(response, 404, { error: "no such call" }); return; }
  if (m[2]) {
    if (request.method !== "POST") { sendJson(response, 405, { error: "POST only" }); return; }
    try { await calls.end(m[1]); sendJson(response, 202, { ending: true }); }
    catch (error) { sendJson(response, error.statusCode ?? 500, { error: error.statusCode ? error.message : "the call could not be ended" }); }
    return;
  }
  if (request.method !== "GET") { sendJson(response, 405, { error: "GET only" }); return; }
  const t = calls.transcript(m[1]);
  if (!t) { sendJson(response, 404, { error: "no such call" }); return; }
  sendJson(response, 200, t);
}
