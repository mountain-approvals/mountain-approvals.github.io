/**
 * What is approved with Face ID when the work is a one-off script (decision record 0396). Published with the page too.
 *
 * It is the script's counterpart of `request.mjs`, in a file of its own so that a change here leaves the check of
 * database updates, and its fingerprint, alone. Like that file it runs where a request is made, in a browser and in
 * the job, so it uses only what all three have.
 *
 * The sentences about the risk are worked out here from the numbers and the tables. `parseScriptRequest` refuses a
 * request that shows any others, on the page as well as in the job, so whoever makes a request cannot soften them.
 */
import { MAX_REQUEST_CHARS, RequestError, UNDO, mayApprove, migrationTags, parseRequest } from "./request.mjs";

/** The page's one sentence when the job could not count or take back what a script does. It cannot be approved. */
export const SCRIPT_NO_WORDS = "This script does something the job cannot count or take back. Do not approve it until an agent has explained it on the card.";
const LAST = "The job counts while the script runs. Past these numbers, it undoes everything. It cannot tell whose records they are.";

/**
 * Tables whose rows decide who someone is, what they may reach or what they agreed to. The same list as `ACCESS_ROWS`
 * in `check-note.mjs`; a test holds the two together.
 */
export const ACCESS_TABLES = new Set(
  "auth_account auth_session auth_user auth_verification auth_verification_token coaching_relationship connector_connection consent ingest_credential invitation invite_code invite_code_use support_change support_grant support_switch support_visit trainee trainer workspace workspace_member".split(" "),
);
/** Tables that hold no one's training or health. Any other table counts as health data. */
export const NOT_HEALTH_TABLES = new Set(
  "audit_event auth_account auth_session auth_user auth_verification exercise exercise_alias exercise_video invitation invite_code invite_code_use rate_limit support_grant support_switch workspace workspace_exercise_setting workspace_member".split(" "),
);

/**
 * The scripts the job may run, and how each one's answers read on the page. A script is here only once it has a mode
 * that asks nothing and leaves the access rules alone (`approvedRun`).
 */
const SCRIPTS = {
  "set-up-sandbox-trainee": {
    keys: "action,date",
    line: ({ action, date }) => (action === "reset" && isDate(date) ? `Reset, dated ${longDate(date)}` : null),
  },
};
export const SCRIPT_NAMES = Object.keys(SCRIPTS);
/** Never approved with Face ID, whatever a request says. Both stay a step at the owner's own computer (record 0396). */
const NEVER = {
  "support-access": "giving support access",
  "move-trainee-login": "moving a trainee to another login",
};

const MONTHS = "January February March April May June July August September October November December".split(" ");
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const longDate = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

const bad = (why) => {
  throw new RequestError(`the request is not valid: ${why}`);
};

/**
 * The "Runs with" line of a script the job may run. Throws for any other script, for answers it does not know, and for
 * one that may write the tables of support access: a name can change, so the tables decide too. That no login moves is
 * checked on the records themselves (`logins` in `run-script.mjs`).
 */
export function runsWith(script, answers, writes) {
  if (Object.hasOwn(NEVER, script)) throw new RequestError(`${NEVER[script]} is never approved with Face ID`);
  if (writes.some((t) => t.startsWith("support_"))) throw new RequestError(`${NEVER["support-access"]} is never approved with Face ID`);
  if (!Object.hasOwn(SCRIPTS, script)) throw new RequestError(`${script} is not a script the job may run`);
  const { keys, line } = SCRIPTS[script];
  const text = Object.keys(answers).join() === keys ? line(answers) : null;
  if (text === null) throw new RequestError(`the answers for ${script} are not ones the job knows`);
  return text;
}

const listed = (parts) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);
const records = (n) => `${n} ${n === 1 ? "record" : "records"}`;

/** Every fixed sentence the risk of this request opens with (drawing r1, D469). `limits` is null when nothing can be counted. */
export function riskSentences({ limits, writes }) {
  if (limits === null) return [SCRIPT_NO_WORDS];
  const parts = [["deletes", limits.delete], ["changes", limits.change], ["adds", limits.add]].filter(([, n]) => n > 0);
  const most = listed(parts.map(([verb, n], i) => `${verb} up to ${i === 0 ? records(n) : n}`));
  const health = writes.some((t) => !NOT_HEALTH_TABLES.has(t)) ? ", health data included" : "";
  const out = [`This ${most}, in ${writes.length} ${writes.length === 1 ? "table" : "tables"}${health}.`];
  if (limits.delete > 0) out.push("Only the saved copy can bring deleted records back.");
  else if (limits.change > 0) out.push("If it is wrong, those records stay wrong until they are corrected or the saved copy is restored.");
  if (limits.access > 0) {
    out.push(`Up to ${limits.access} of these records ${limits.access === 1 ? "decides" : "decide"} who can sign in, whose records someone can see, or what a person agreed to share. If that goes wrong, someone could reach records that are not theirs, or lose their own.`);
  }
  return [...out, LAST];
}

/** What the finished page says was counted. */
export const countedSentence = ({ deleted, changed, added }) => `${records(deleted)} deleted, ${changed} changed, ${added} added.`;

const KEYS = ["v", "id", "card", "kind", "title", "changes", "with", "plain", "risk", "undo", "script", "commit", "answers", "writes", "reads", "limits", "expires"];
const LIMITS = ["delete", "change", "add", "access"];
const TABLE = /^[a-z_][a-z0-9_]{0,62}$/;

function line(value, name, max) {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) bad(`${name} is missing or too long`);
  // Control and direction characters could make the page read differently from what is signed.
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(value)) bad(`${name} holds a character that cannot be shown`);
}
const isObject = (o) => o !== null && typeof o === "object" && !Array.isArray(o);

function parseScriptRequest(text) {
  if (text.length > MAX_REQUEST_CHARS) bad("it is empty or too long");
  const r = JSON.parse(text);
  // One spelling only: a repeated key or odd spacing would let two readers see two requests.
  if (JSON.stringify(r) !== text) bad("it is not in its one accepted form");
  if (Object.keys(r).join() !== KEYS.join()) bad("its fields are not the expected ones");
  if (r.v !== 1) bad("its version is unknown");
  if (typeof r.id !== "string" || !/^[0-9a-f]{32}$/.test(r.id)) bad("its id is malformed");
  if (typeof r.card !== "string" || !/^KTD-\d{1,6}$/.test(r.card)) bad("its card is malformed");
  line(r.title, "the title", 160);
  line(r.changes, "what changes", 1200);
  line(r.with, "what it runs with", 200);
  line(r.risk, "the risk", 1200);
  if (r.undo !== UNDO) bad("how to undo it is not the fixed sentence");
  if (typeof r.script !== "string" || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(r.script)) bad("its script is malformed");
  if (typeof r.commit !== "string" || !/^[0-9a-f]{40}$/.test(r.commit)) bad("its commit is malformed");
  if (!isObject(r.answers) || Object.entries(r.answers).some(([k, v]) => !/^[a-z]{1,20}$/.test(k) || typeof v !== "string" || !/^[a-z0-9-]{1,40}$/.test(v))) bad("its answers are malformed");
  for (const name of ["writes", "reads"]) {
    const list = r[name];
    if (!Array.isArray(list) || list.length > 80 || !list.every((t) => typeof t === "string" && TABLE.test(t))) bad(`the tables it ${name} are malformed`);
    if ([...new Set(list)].sort().join() !== list.join()) bad(`the tables it ${name} are not in order, or one is named twice`);
  }
  if (r.writes.length === 0) bad("it names no table to write");
  if (r.reads.some((t) => r.writes.includes(t))) bad("a table is named twice");
  if (r.limits !== null) {
    if (!isObject(r.limits) || Object.keys(r.limits).join() !== LIMITS.join()) bad("its numbers are malformed");
    if (!LIMITS.every((k) => Number.isSafeInteger(r.limits[k]) && r.limits[k] >= 0 && r.limits[k] <= 100_000)) bad("its numbers are malformed");
    const all = mostRecords(r);
    if (all === 0) bad("it may change nothing");
    if (r.limits.access > all) bad("its numbers do not add up");
  }
  if (JSON.stringify(r.plain) !== JSON.stringify(riskSentences(r))) bad("its plain words are not the ones its numbers give");
  if (typeof r.expires !== "string" || Number.isNaN(Date.parse(r.expires)) || new Date(r.expires).toISOString() !== r.expires) bad("its expiry is malformed");
  return r;
}

/** The request in `text`, of either kind, checked. Throws `RequestError` on anything it does not know. */
export function parseApproval(text) {
  let kind = null;
  try {
    kind = JSON.parse(text)?.kind;
  } catch {
    // `parseRequest` says what is wrong with it.
  }
  return kind === "script" ? parseScriptRequest(text) : parseRequest(text);
}

export const isScript = (request) => request.kind === "script";
/** Whether the page can say what the request does. Without that there is no button, and the job refuses. */
export const canApprove = (request) => (isScript(request) ? request.limits !== null : mayApprove(request));
/** The most records a script may delete, change and add together. */
export const mostRecords = ({ limits }) => limits.delete + limits.change + limits.add;
/** How many changes were approved, for a run that ended without saying how far it got. */
export const changesApproved = (request) => (isScript(request) ? mostRecords(request) : migrationTags(request).length);
