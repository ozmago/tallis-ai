// Fixed ports 7202/7210 are namespace-isolated inside each cell container; concurrent runs never share them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The cell port inside the cell (7200 in the image test; another for a lane's own fixture cell).
const api = `http://127.0.0.1:${process.env.TALLIS_CELL_PORT ?? 7200}`;
const fixture = "http://127.0.0.1:7202";
const token = process.env.TALLIS_CUSTOMER_TOKEN;
const phase = process.argv[2];
const eventsPath = "/data/conversations/events.jsonl";

assert(token, "TALLIS_CUSTOMER_TOKEN is required");

function durableEvents() {
  try {
    return readFileSync(eventsPath, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function lastSeq() {
  return durableEvents().at(-1)?.seq ?? 0;
}

async function json(path, { method = "GET", body, customer = true } = {}) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      ...(customer ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value = response.status === 204 ? null : await response.json();
  assert(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(value)}`);
  return value;
}

async function configure(body) {
  const response = await fetch(`${fixture}/fixture/configure`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 204);
}

async function streamAfter(cursor, until, timeoutMs = 30_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const events = [];
  try {
    const response = await fetch(`${api}/events`, {
      headers: {
        authorization: `Bearer ${token}`,
        "last-event-id": String(cursor),
      },
      signal: controller.signal,
    });
    assert(response.ok, `GET /events: ${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = pending.indexOf("\n\n")) >= 0) {
        const block = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        const data = block.split("\n").find((line) => line.startsWith("data: "));
        if (!data) continue;
        const event = JSON.parse(data.slice(6));
        events.push(event);
        if (until(event, events)) {
          controller.abort();
          return events;
        }
        if (event.type === "run_ended") {
          throw new Error(`run ended before awaited event: ${JSON.stringify(event)}`);
        }
      }
    }
  } catch (error) {
    if (error.name !== "AbortError") throw error;
  } finally {
    clearTimeout(timeout);
  }
  throw new Error(`event wait timed out after seq ${cursor}; saw ${JSON.stringify(events)}`);
}

// agent-process lane: TALLIS_DONE_TEST_ID runs a flow again on a cell that already ran it: its own message ids, and
// other people (the broker keeps each person's limit across restarts).
const again = /^[a-z0-9-]{1,20}$/.test(process.env.TALLIS_DONE_TEST_ID ?? "") ? `-${process.env.TALLIS_DONE_TEST_ID}` : "";
// Never the ui walk's people (qa/real/image-walk.mjs PEOPLE): the walk runs on the same cell after.
const OTHER_PERSON = { jungong: "ines-carvalho", "basel-yousef": "rui-matos", "henry-purchase": "clara-neves" };
async function sendProfile(slug, clientMessageId) {
  const person = again ? OTHER_PERSON[slug] ?? slug : slug;
  return json("/chat", {
    method: "POST",
    body: {
      text: `Connect with http://127.0.0.1:7210/in/${person}/`,
      clientMessageId: `${clientMessageId}${again}`,
    },
  });
}

// The card the chat shows (lane approval-card): the person as read on their page and the action's hash,
// which the approval must carry back.
function cardFor(proposalId) {
  const card = durableEvents().find((event) => event.type === "approval_needed" && event.proposalId === proposalId);
  assert(card, `no approval card for ${proposalId}`);
  assert.match(card.actionSha256 ?? "", /^[a-f0-9]{64}$/, "the card carries the action's hash");
  assert(card.targetName, "the card names the person read on their page");
  assert(["policy", "agent"].includes(card.reasonSource), "the card says whose words the reason is");
  return card;
}

async function answerCard(proposalId) {
  const card = cardFor(proposalId);
  // Without the card's hash, an approval records nothing.
  const bare = await fetch(`${api}/broker/answer`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ proposalId, answer: "approved" }),
  });
  assert.equal(bare.status, 400, "an approval without the card's hash is refused");
  return json("/broker/answer", {
    method: "POST",
    body: { proposalId, answer: "approved", actionSha256: card.actionSha256 },
  });
}

async function approveAndFinish(approval) {
  const events = await Promise.all([
    streamAfter(approval.seq, (event) => event.type === "run_ended"),
    answerCard(approval.proposalId),
  ]).then(([stream]) => stream);
  assert.deepEqual(flow(events), ["approval_closed", "receipt", "run_ended"]);
  assert.equal(events.at(-1).state, "done");
  for (let index = 0; index < events.length; index += 1) {
    assert.equal(events[index].seq, approval.seq + index + 1);
  }
  return events.at(-1);
}


// first-login (decision 67): the person signs in on the site's own page, as on the live screen: a tap on each box, the
// invented credentials typed into it (the browser's own text input, replacing what is there), a tap on its button. Over the
// cell Chromium's CDP, outside the agent's connection, as the live screen is. Never a cookie or a signed-in flag.
// first-login: the boxes' lengths at each step of the last sign-in (for a failing run; never values).
const sentLog = [];
async function onFixturePage(steps, address = "127.0.0.1:7210") {
  const targets = await fetch("http://127.0.0.1:9222/json/list").then((response) => response.json());
  // The tab the help is about (other flows left fixture tabs open): the first page at that address.
  const target = targets.find((candidate) => candidate.type === "page" && candidate.url.includes(address));
  assert(target, `Chromium has no page at ${address}: ${targets.filter((t) => t.type === "page").map((t) => t.url).join(" ")}`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let next = 0;
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    const timeout = setTimeout(() => reject(new Error(`CDP ${method} timed out`)), 10_000);
    const onMessage = (message) => {
      const response = JSON.parse(message.data);
      if (response.id !== id) return;
      socket.removeEventListener("message", onMessage);
      clearTimeout(timeout);
      if (response.error) reject(new Error(response.error.message)); else resolve(response.result);
    };
    socket.addEventListener("message", onMessage);
    socket.send(JSON.stringify({ id, method, params }));
  });
  // A wait on the page's own state, bounded: the document loaded, then the element there and still (the same box at two
  // reads apart), so a tap lands on it even on a loaded box. Its middle, or null when it never settles.
  const settled = async (selector) => (await call("Runtime.evaluate", { returnByValue: true, awaitPromise: true, expression:
    `new Promise((resolve) => {
      const end = Date.now() + 10000, frame = () => new Promise((r) => setTimeout(r, 40));   // no animation frame: a background tab may not draw
      const box = () => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
      const look = async () => {
        while (Date.now() < end) {
          if (document.readyState === "complete") { const a = box(); await frame(); await frame(); const b = box(); if (a && b && a.x === b.x && a.y === b.y) return resolve(b); }
          await new Promise((r) => setTimeout(r, 100));
        }
        resolve(null);
      };
      look();
    })` }).catch(() => ({ result: { value: null } }))).result.value;
  const tapAt = async (at) => { for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 }); };
  const tap = async (selector) => {
    let at = null;
    for (let i = 0; i < 3 && !at; i++) at = await settled(selector);   // a navigation may replace the document meanwhile
    assert(at, `no ${selector} settled on the page`);
    await tapAt(at);
  };
  // The element's own focus event (or its having the caret already), armed before the tap and awaited after it, bounded.
  const armFocus = (selector) => call("Runtime.evaluate", { expression: `window.__focusWait = new Promise((resolve) => {
    const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return resolve(false);
    if (document.activeElement === el) return resolve(true);
    el.addEventListener("focus", () => resolve(true), { once: true }); setTimeout(() => resolve(document.activeElement === el), 5000); })` });
  const focusCame = async () => (await call("Runtime.evaluate", { returnByValue: true, awaitPromise: true, expression: "window.__focusWait" })).result.value === true;
  // As a careful person types over what a box holds: tap it, wait until it has the caret, select all of it (and see it
  // selected), type; if it does not hold exactly that, select all and type it once more. (gate:image: in the busy cell the
  // select ran before the tap's focus, so the text went in the middle of what the site prefilled.)
  const ev = async (expression) => (await call("Runtime.evaluate", { returnByValue: true, expression })).result.value;
  const type = async (selector, text) => {
    const focused = `document.activeElement === document.querySelector(${JSON.stringify(selector)})`;
    // The tap, then its focus event; once more (measured again) if the box did not take the caret, then a plain failure.
    let caret = false;
    for (let attempt = 0; attempt < 2 && !caret; attempt++) {
      const at = await settled(selector);
      assert(at, `no ${selector} settled on the page`);
      await armFocus(selector);
      await tapAt(at);
      caret = await focusCame();
    }
    assert(caret, `${selector} did not take the caret after two taps`);
    let holds = false;
    for (let attempt = 0; attempt < 2 && !holds; attempt++) {
      const selected = await ev(`(() => { const el = document.activeElement; el.select(); return el.selectionStart === 0 && el.selectionEnd === el.value.length; })()`);
      assert(selected, `${selector}: its text could not be selected`);
      await call("Input.insertText", { text });
      // The box holds exactly what was typed (compared in the page; nothing is printed).
      holds = await ev(`${focused} && document.activeElement.value === ${JSON.stringify(text)}`);
    }
    assert(holds, `${selector} does not hold what was typed (${await ev(`document.querySelector(${JSON.stringify(selector)}).value.length`)} characters for ${text.length})`);
  };
  const key = async (name, code, keyCode, text) => {
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode: keyCode, ...(text ? { text } : {}) });
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: keyCode });
  };
  // Send the form as a person on a phone does: Go (Enter) in the box that has focus, after Escape closes any suggestion
  // list the browser drew over the page (gate:image: a tap on the button did not send it, the page stayed on the form).
  // If the page has still not left the form, its button. `sent` counts the form's own submit events (in the page).
  // The boxes' lengths now (never their values), for a failing run: what the form will send.
  const lengths = async (when) => {
    const value = (await call("Runtime.evaluate", { returnByValue: true, expression: `[...document.querySelectorAll("input")].filter((i) => i.type !== "hidden").map((i) => i.name + "=" + i.value.length).join(",") + " focus=" + (document.activeElement?.name || document.activeElement?.tagName)` }).catch(() => ({ result: { value: "(unread)" } }))).result.value;
    sentLog.push(`${when}: ${value}`);
  };
  const send = async (button) => {
    await call("Runtime.evaluate", { expression: `window.__sent = 0; for (const f of document.forms) f.addEventListener("submit", () => { window.__sent += 1; });` });
    await lengths("typed");
    await key("Escape", "Escape", 27);
    await lengths("after Escape");
    await key("Enter", "Enter", 13, "\r");
    const left = async () => (await call("Runtime.evaluate", { returnByValue: true, expression: `location.pathname` }).catch(() => ({ result: { value: "(navigating)" } }))).result.value !== "/login";
    for (let i = 0; i < 20 && !(await left()); i++) await new Promise((resolve) => setTimeout(resolve, 250));
    if (!(await left())) {
      const sent = (await call("Runtime.evaluate", { returnByValue: true, expression: "window.__sent" })).result.value;
      await lengths("before the button");
      process.stderr.write(`help: Enter did not leave the form (submit events: ${sent}); the button next\n`);
      await tap(button);
    }
  };
  try { await steps({ tap, type, send }); } finally { socket.close(); }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

async function until(check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) return null;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// Step notes (agent_message with a run id) feed the live status line; the flow checks leave them out.
const flow = (events) => events.filter((event) => !(event.type === "agent_message" && event.runId)).map((event) => event.type);

if (phase === "connect-start") {
  await configure({ signedIn: true, connected: [] });
  const cursor = lastSeq();
  const response = await sendProfile("jungong", "done-connect");
  assert(response.messageId && response.jobId);
  const opening = await streamAfter(cursor, (event) => event.type === "approval_needed");
  assert.deepEqual(flow(opening), ["customer_message", "run_started", "approval_needed"]);
  assert(opening.some((event) => event.type === "agent_message" && event.runId && /^(Opening|Reading)/.test(event.text)), "no step note before the approval");
  const beforeDuplicate = durableEvents().length;
  assert.deepEqual(await sendProfile("jungong", "done-connect"), response);
  assert.equal(durableEvents().length, beforeDuplicate, "duplicate clientMessageId appended an event");
  const approval = opening.at(-1);
  process.stdout.write(JSON.stringify({ proposalId: approval.proposalId, seq: approval.seq }));
} else if (phase === "connect-finish") {
  // The broker process was restarted while the run waited for this approval.
  const proposalId = process.argv[3];
  const seq = Number(process.argv[4]);
  assert(proposalId && Number.isSafeInteger(seq));
  await approveAndFinish({ proposalId, seq });
  process.stdout.write("connect flow passed\n");
} else if (phase === "refused-links") {
  const cursor = lastSeq();
  const response = await json("/chat", {
    method: "POST",
    body: {
      // Refusals review R5, R16/R18: a profile link in another form is now a profile; these two stay refused, each with its reason.
      text: "Connect with http://127.0.0.1:7210/messaging/thread/1/ and http://evil.test/in/jungong/",
      clientMessageId: "done-refused-links",
    },
  });
  assert.equal(response.jobId, undefined);
  const events = await streamAfter(cursor, (event) => event.type === "agent_message");
  assert.deepEqual(flow(events), ["customer_message", "agent_message"]);
  assert.match(events.at(-1).text, /^I did not use these links:\n- `http:\/\/127\.0\.0\.1:7210\/messaging\/thread\/1\/`\. That is a messaging page\./);
  assert.match(events.at(-1).text, /\n- `http:\/\/evil\.test\/in\/jungong\/`\. That site is on a private network\./);
  process.stdout.write("refused links flow passed\n");
} else if (phase === "help") {
  await configure({ signedIn: false, connected: [] });
  const cursor = lastSeq();
  await sendProfile("henry-purchase", "done-help");
  const opening = await streamAfter(cursor, (event) => event.type === "help_needed");
  assert.deepEqual(flow(opening), ["customer_message", "run_started", "help_needed"]);
  const help = opening.at(-1);
  const live = await json("/live/open", { method: "POST" });
  assert.match(live.url, /^\/live\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\/vnc\.html$/);
  // first-login (BUG MO2): a Done while the page still shows the sign-in is refused, and nothing is claimed.
  const early = await fetch(`${api}/help/handback`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ helpId: help.helpId }) });
  assert.equal(early.status, 409, "a Done beside the sign-in wall is refused");
  assert.equal((await early.json()).code, "still_sign_in");
  assert(!durableEvents().some((event) => event.type === "help_closed" && event.helpId === help.helpId), "no close, no claim");
  // The person signs in on the site itself (decision 67): Sign in, the invented email and password typed, its button.
  const resumedPromise = streamAfter(help.seq, (event) => event.type === "approval_needed", 60_000);
  await onFixturePage(async ({ tap, type, send }) => {
    await tap('a[href="/login"]');
    await type('input[name="session_key"]', "founder@example.test");
    await type('input[name="session_password"]', "fixture-password-never-shown");
    await send('button[type="submit"]');
  }, "127.0.0.1:7210/in/henry-purchase/");
  // The site took it: signed in by its own form, and the tab has moved past the login (else: what the page shows, no Done).
  const pagesNow = async () => (await fetch("http://127.0.0.1:9222/json/list").then((response) => response.json()).catch(() => []))
    .filter((t) => t.type === "page").map((t) => `${t.url} "${t.title}"`).join(" | ");
  const took = await until(async () => (await fetch(`${fixture}/fixture/state`).then((response) => response.json()).catch(() => null))?.config?.signedIn === true
    && !(await pagesNow()).includes("/login"), 15_000);
  const siteState = await fetch(`${fixture}/fixture/state`).then((response) => response.json()).catch(() => null);
  const tries = `${siteState?.signInTries}, last: ${JSON.stringify(siteState?.signInLast)}; in the page: ${sentLog.join(" / ")}`;
  assert(took, `the sign-in typed into the site did not take (form submits that reached the site: ${tries}); pages: ${await pagesNow()}`);
  // The cell sees the sign-in gone and carries on by itself; a Done still works if it has not yet.
  const closed = await until(() => durableEvents().find((event) => event.type === "help_closed" && event.helpId === help.helpId), 15_000);
  if (!closed) {
    // What the cell had, if the Done below is refused: the site's state and the pages open (addresses and titles only).
    const state = await fetch(`${fixture}/fixture/state`).then((response) => response.json()).catch(() => null);
    const pages = await fetch("http://127.0.0.1:9222/json/list").then((response) => response.json()).catch(() => []);
    process.stderr.write(`help: no close by itself; site signedIn=${state?.config?.signedIn}; pages: ${pages.filter((t) => t.type === "page").map((t) => `${t.url} "${t.title}"`).join(" | ")}\n`);
    await json("/help/handback", { method: "POST", body: { helpId: help.helpId } });
  }
  const resumed = await resumedPromise;
  assert.deepEqual(flow(resumed).filter((type) => type !== "agent_message"), ["help_closed", "approval_needed"]);
  assert.equal(resumed[0].signedIn, true, "Signed in only on the page's evidence, and here the page shows it");
  await approveAndFinish(resumed.at(-1));
  process.stdout.write(`help flow passed (${closed ? "carried on by itself" : "Done"} after the sign-in typed into the site)\n`);
} else if (phase === "restart-start") {
  await configure({ signedIn: true, connected: [] });
  const cursor = lastSeq();
  await sendProfile("basel-yousef", "done-restart");
  const opening = await streamAfter(cursor, (event) => event.type === "approval_needed");
  const approval = opening.at(-1);
  process.stdout.write(JSON.stringify({ proposalId: approval.proposalId, seq: approval.seq }));
} else if (phase === "restart-resume") {
  const proposalId = process.argv[3];
  const seq = Number(process.argv[4]);
  assert(proposalId && Number.isSafeInteger(seq));
  const resumedPromise = streamAfter(seq, (event) => ["approval_needed", "run_ended"].includes(event.type));
  await answerCard(proposalId);
  const resumed = await resumedPromise;
  assert.equal(resumed[0].type, "approval_closed");
  if (resumed.at(-1).type === "approval_needed") {
    assert.deepEqual(flow(resumed), ["approval_closed", "approval_needed"]);
    await approveAndFinish(resumed.at(-1));
  } else {
    assert.equal(resumed.at(-1).state, "done");
  }
  process.stdout.write("restart flow passed\n");
} else {
  throw new Error(`unknown phase: ${phase}`);
}
