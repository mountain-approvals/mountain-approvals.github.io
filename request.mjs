/**
 * What is approved with Face ID (record 0385): one request, as one JSON text. This file is also published with the page.
 *
 * The page shows the fields of that text and the job acts on the same text, so what was shown and what is run
 * cannot differ. The passkey signs `challengeOf(text)`; changing any character makes the approval worthless.
 *
 * This file runs in three places: where a request is made, on the approval page (in a browser) and in the job. It therefore uses only what all three have, and takes its SHA-256 as a function.
 */
export const MAX_REQUEST_CHARS = 12_000;
/** A request is approved within a week or made again, so an old link cannot start work nobody remembers. */
export const MAX_LIFE_MS = 7 * 24 * 3600 * 1000;

/** The page's first sentence when `check-note.mjs` has no words for a refusal. Such a request cannot be approved. */
export const NO_WORDS = "The automatic check refused something this page cannot put in plain words. Do not approve it until an agent has explained it on the card.";
export const mayApprove = (request) => !request.plain.includes(NO_WORDS);

/** How every request says it is undone. Fixed, so whoever makes a request cannot promise anything else. */
export const UNDO = "Restore the copy saved just before the change. Anything logged after that is lost.";

/** SQL the job runs. The migrations come from the app's main. The role files are the job's own copies. */
export const MIGRATION_PATH = /^drizzle\/\d{4}_[a-z0-9_]+\.sql$/;
export const ROLE_PATHS = ["ops/db/roles.sql", "ops/db/roles-and-grants.sql"];

const KEYS = ["v", "id", "card", "kind", "title", "changes", "plain", "check", "risk", "undo", "files", "expires"];

export class RequestError extends Error {}
const bad = (why) => {
  throw new RequestError(`the request is not valid: ${why}`);
};

function line(value, name, max) {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) bad(`${name} is missing or too long`);
  // Control and direction characters could make the page read differently from what is signed.
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(value)) bad(`${name} holds a character that cannot be shown`);
}

/** The request in `text`, checked. Throws `RequestError` on anything it does not know, extra fields included. */
export function parseRequest(text) {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_REQUEST_CHARS) bad("it is empty or too long");
  let r;
  try {
    r = JSON.parse(text);
  } catch {
    bad("it is not JSON");
  }
  if (r === null || typeof r !== "object" || Array.isArray(r)) bad("it is not an object");
  // One spelling only: a repeated key or odd spacing would let two readers see two requests.
  if (JSON.stringify(r) !== text) bad("it is not in its one accepted form");
  if (Object.keys(r).join() !== KEYS.join()) bad("its fields are not the expected ones");
  if (r.v !== 1) bad("its version is unknown");
  if (typeof r.id !== "string" || !/^[0-9a-f]{32}$/.test(r.id)) bad("its id is malformed");
  if (typeof r.card !== "string" || !/^KTD-\d{1,6}$/.test(r.card)) bad("its card is malformed");
  if (r.kind !== "migration") bad("its kind is unknown");
  line(r.title, "the title", 160);
  line(r.changes, "what changes", 1200);
  // What `check-note.mjs` says, and then what the builder says. The job checks the first two against its own answer.
  if (!Array.isArray(r.plain) || r.plain.length === 0 || r.plain.length > 9) bad("its plain words are malformed");
  for (const p of r.plain) line(p, "a plain sentence", 400);
  if (r.check !== "") line(r.check, "what the check says", 1000);
  line(r.risk, "the risk", 1200);
  if (r.undo !== UNDO) bad("how to undo it is not the fixed sentence");
  if (typeof r.expires !== "string" || Number.isNaN(Date.parse(r.expires)) || new Date(r.expires).toISOString() !== r.expires) bad("its expiry is malformed");

  if (!Array.isArray(r.files) || r.files.length > 60) bad("its files are malformed");
  for (const f of r.files) {
    if (f === null || typeof f !== "object" || Object.keys(f).join() !== "path,sha256") bad("a file is malformed");
    if (typeof f.path !== "string" || !(MIGRATION_PATH.test(f.path) || ROLE_PATHS.includes(f.path))) bad("a file is not one the job may run");
    if (typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) bad("a file has no fingerprint");
  }
  const paths = r.files.map((f) => f.path);
  if (new Set(paths).size !== paths.length) bad("a file is named twice");
  for (const p of ROLE_PATHS) if (!paths.includes(p)) bad(`${p} is missing`);
  if (migrationTags(r).length === 0) bad("it names no migration");
  return r;
}

/** The approved migrations, in the order they were approved in. */
export function migrationTags(request) {
  return request.files.filter((f) => MIGRATION_PATH.test(f.path)).map((f) => f.path.slice("drizzle/".length, -".sql".length));
}

/**
 * Whether the request's two role files differ from `own` (path to fingerprint), the reviewed copies the job holds.
 * They run as the database's owner and the automatic check never reads them, so a changed one cannot be approved here:
 * it goes to the job through its own update, on the Mac.
 */
export function rolesDiffer(files, own) {
  return files.some((f) => ROLE_PATHS.includes(f.path) && own?.[f.path] !== f.sha256);
}

/** Throws when the request is past its expiry, or claims a longer life than any request may have. */
export function checkExpiry(request, now) {
  const left = Date.parse(request.expires) - now.getTime();
  if (left <= 0) throw new RequestError("the request has expired; a new one is needed");
  if (left > MAX_LIFE_MS) throw new RequestError("the request expires too far ahead");
}

/** The bytes the passkey signs over. The first line keeps this signature from meaning anything elsewhere. */
export function challengeInput(text) {
  return new TextEncoder().encode(`mountain-approval-v1\n${text}`);
}
