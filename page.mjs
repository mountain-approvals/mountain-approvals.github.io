/**
 * The page where production work is approved with Face ID.
 *
 * It lives in its own public repository, because the passkey belongs to its address. It holds no secret. The request is in the link, after the `#`, so it is never sent to a server
 * by opening the page. Everything from the link or the network is written with `textContent`.
 */
import { challengeInput, checkExpiry, migrationTags } from "./request.mjs";
import { canApprove, countedSentence, isScript, parseApproval } from "./script-request.mjs";

const POLL_MS = 45_000; // GitHub answers 60 anonymous reads an hour for one address.
/** How long "sent" is believed before the job has taken the request. After that the button comes back. */
const SENT_MS = 10 * 60_000;
/** The job stops by itself after 45 minutes, so a longer "working" means it was cut off. */
const LONG_MS = 60 * 60_000;

const main = document.querySelector("main");
const toB64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const fromB64 = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const paragraphs = (texts) => texts.map((textContent) => el("p", { textContent }));
const facts = (...pairs) => el("dl", {}, ...pairs.flatMap(([t, d]) => [el("dt", { textContent: t }), Array.isArray(d) ? el("dd", {}, ...paragraphs(d)) : el("dd", { textContent: d })]));
const end = (...children) => el("div", { className: "end" }, ...children);
const note = (textContent) => el("p", { className: "note", textContent });
const clock = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

let shown = "";
/** Draws a screen, unless it is already the one on display, so a poll never closes an open section or moves focus. */
function show(key, title, sub, ...parts) {
  if (key === shown) return;
  const first = shown === "";
  shown = key;
  const h1 = el("h1", { textContent: title, tabIndex: -1 });
  main.replaceChildren(h1, el("p", { className: "sub", textContent: sub }), ...parts);
  if (!first) h1.focus();
}

const MIGRATION_STEPS = [
  ["approved", "Approved with Face ID"],
  ["merged", "Merge the change"],
  ["copied", "Save a rollback copy"],
  ["updated", "Update the database"],
];
const SCRIPT_STEPS = [
  ["approved", "Approved with Face ID"],
  ["copied", "Save a rollback copy"],
  ["ran", "Run the script and count"],
  ["kept", "Keep the changes"],
];
function steps(names, done, working) {
  const next = working ? names.findIndex(([k]) => !done[k]) : -1;
  return el("ol", {}, ...names.map(([k, name], i) => el("li", { className: done[k] ? "" : i === next ? "now" : "wait" }, name, el("span", { textContent: done[k] ? clock(done[k]) : i === next ? "Now" : "" }))));
}

const WHY = {
  changed: "The change on main is not the one you approved.",
  "not-merged": "The change was not merged in time.",
  "not-pending": "Production is not in the state this change was written for.",
  failed: "The run failed before it reached the database.",
  limit: "The script went past the numbers you approved, so the job undid all of it.",
};

function showStatus(request, status) {
  const where = `${request.card}, production database`;
  const key = JSON.stringify(status);
  const stepNames = isScript(request) ? SCRIPT_STEPS : MIGRATION_STEPS;
  if (status.state === "done") {
    const counted = isScript(request) && status.counted ? [facts(["What was counted", countedSentence(status.counted)])] : [];
    return show(key, "Done", request.title, steps(stepNames, status.steps, false), ...counted, end(note("Nothing else is needed.")));
  }
  if (status.state === "stopped") {
    const why = status.reason === "undone" ? [] : [["Why", WHY[status.reason] ?? WHY.failed]];
    return show(key, "Stopped. Nothing was changed", where, facts(...why, ["What happens next", "An agent looks into it. If it needs your approval again, a new link goes on the card with what is different."]), end(note("You do not need to do anything now.")));
  }
  if (status.state === "partway") {
    const made = status.made >= 0 ? `${status.made} of ${status.of} changes ${status.made === 1 ? "was" : "were"} made.` : `It is not known how many of the ${status.of} changes were made.`;
    return show(key, "Stopped part way", where, facts(["What is true now", `${made} The copy saved before the start is intact.`], ["What happens next", "An agent finds the cause. Finishing the work or going back is your decision, and it comes to you as a card."]), end(note("Nothing more runs until you decide.")));
  }
  const long = Date.now() - Date.parse(status.steps.approved) > LONG_MS;
  return show(`${key}${long}`, "Approved. Working on it", where, steps(stepNames, status.steps, !long), end(note(long ? "This is taking longer than it should. An agent looks into it, and the card says what happened." : "You can close this page. The card closes by itself when this is done.")));
}

async function readStatus(config, id) {
  const r = await fetch(`https://api.github.com/repos/${config.repository}/contents/status/${id}.json`, { headers: { Accept: "application/vnd.github.raw+json" }, cache: "no-store" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("the status could not be read");
  const status = await r.json();
  if (status?.v !== 1 || typeof status.steps?.approved !== "string") throw new Error("the status is not one this page knows");
  return status;
}

/** When this page sent an approval the job has not taken yet. Also kept in the browser, for a reload. */
const sent = new Map();
function markSent(id) {
  sent.set(id, new Date().toISOString());
  try {
    localStorage.setItem(`sent:${id}`, sent.get(id));
  } catch {
    // A private window may refuse. Then only a reload forgets it, and a second approval is refused by the job.
  }
}
function sentAt(id) {
  let at = sent.get(id);
  try {
    at ??= localStorage.getItem(`sent:${id}`);
  } catch {
    // As above.
  }
  return at && Date.now() - Date.parse(at) < SENT_MS ? at : null;
}

async function approve(config, text, request, button, line) {
  button.disabled = true;
  try {
    try {
      checkExpiry(request, new Date());
    } catch {
      showUnusable(request, new Date(request.expires) <= new Date());
      return;
    }
    const challenge = await crypto.subtle.digest("SHA-256", challengeInput(text));
    let answer;
    try {
      answer = await navigator.credentials.get({
        publicKey: { challenge, userVerification: "required", allowCredentials: [{ type: "public-key", id: fromB64(config.credentialId) }] },
      });
    } catch {
      line.textContent = "Face ID did not finish, so nothing was sent. You can try again.";
      return;
    }
    const { authenticatorData, clientDataJSON, signature } = answer.response;
    const approval = { authenticatorData: toB64(authenticatorData), clientDataJSON: toB64(clientDataJSON), signature: toB64(signature) };
    let ok = false;
    try {
      // text/plain, so the browser sends it without asking the app first. The app checks the signature itself.
      ok = (await fetch(config.relay, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ request: text, approval }) })).ok;
    } catch {
      // Not known whether it arrived. An approval works once, so sending it again is safe.
    }
    if (!ok) {
      line.textContent = "The approval could not be sent. Check the connection and try again.";
      return;
    }
    markSent(request.id);
    await refresh(config, text, request);
  } finally {
    button.disabled = false;
  }
}

function showWaiting(config, text, request) {
  const until = new Date(request.expires).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  // Nothing to tap when the page cannot say what was refused or counted. The job refuses such a request too.
  const held = !canApprove(request);
  const line = note(held ? "Close this page to do nothing." : `Close this page to do nothing. The link works until ${until}.`);
  line.setAttribute("role", "status");
  const button = el("button", { type: "button", textContent: "Approve with Face ID" });
  button.addEventListener("click", () => approve(config, text, request, button, line));
  const script = isScript(request);
  const rows = script
    ? [["What changes", request.changes], ["Runs with", request.with], ["Risk", [...request.plain, `Added by the builder: ${request.risk}`]], ["How to undo it", request.undo]]
    : [["What changes", request.changes], ["Risk", [...request.plain, `Added by the builder: ${request.risk}`]], ["How to undo it", request.undo]];
  const details = script
    ? [
        `${request.script}, version ${request.commit.slice(0, 7)} on main. If the script, anything it uses or an answer above changes after this approval, nothing runs.`,
        `Tables it may touch: ${[...request.writes, ...request.reads].sort().join(", ")}. It can reach no other.`,
      ]
    : [`${migrationTags(request).join(", ")}, and the two role files. If any of them changes after this approval, nothing runs.`, ...(request.check ? [`The check's own words: ${request.check}`] : [])];
  show(
    "waiting",
    request.title,
    `${request.card}, production database`,
    facts(...rows),
    el("details", {}, el("summary", { textContent: "What exactly runs" }), ...paragraphs(details)),
    held ? end(line) : end(button, line),
  );
}

function showUnusable(request, expired) {
  show("unusable", expired ? "This link has expired" : "This link does not work", request?.card ?? "", facts(["What happens next", "Nothing ran. The card gets a new link if the change is still wanted."]));
}

const showOffline = () => show("offline", "This page could not load", "", facts(["What happens next", "Check the connection and open the link again."]));

let timer;
let current = null;
/** Shows where the request stands now, and looks again later while that can still change. */
async function refresh(config, text, request) {
  clearTimeout(timer);
  let status;
  try {
    status = await readStatus(config, request.id);
  } catch {
    // Not known. What is on display stays; the job refuses a used approval, so the button may still be offered.
  }
  if (current?.request !== request) return; // Another link was opened meanwhile.
  const sentTime = sentAt(request.id);
  if (status) {
    showStatus(request, status);
    if (status.state !== "working") return;
  } else if (status === null || !shown.startsWith("{")) {
    const expired = new Date(request.expires) <= new Date();
    if (sentTime) showStatus(request, { state: "working", steps: { approved: sentTime } });
    else if (expired && status === undefined) return showOffline();
    else if (expired) return showUnusable(request, true);
    else return showWaiting(config, text, request);
  }
  timer = setTimeout(() => refresh(config, text, request), POLL_MS);
}

async function start() {
  clearTimeout(timer);
  shown = "";
  current = null;
  // Inside another page the button could be covered by something else.
  if (window.top !== window.self) return showUnusable(null, false);
  let text;
  let request;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(fromB64(location.hash.slice(1)));
    request = parseApproval(text);
  } catch {
    return showUnusable(null, false);
  }
  const mine = (current = { request });
  try {
    const config = await (await fetch("config.json", { cache: "no-store" })).json();
    if (current !== mine) return;
    Object.assign(mine, { config, text });
    await refresh(config, text, request);
  } catch {
    if (current === mine) showOffline();
  }
}

window.addEventListener("hashchange", start);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && current?.config && shown.startsWith("{")) refresh(current.config, current.text, current.request);
});
start();
