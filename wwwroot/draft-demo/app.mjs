import { openDrafts, readDraft, writeDraft } from "./drafts.mjs";

const byId = id => document.getElementById(id);
const session = byId("session");
const editor = byId("draft");
const save = byId("save");
const review = byId("review");
const dialog = byId("comparison");
const status = byId("status");
const reviewStatus = byId("review-status");
const keep = byId("keep");
const adopt = byId("adopt");
const sessions = new Map();
const pending = new Set();
const requestedSession = new URL(location.href).searchParams.get("session");
if ([...session.options].some(option => option.value === requestedSession)) session.value = requestedSession;
const bus = typeof BroadcastChannel === "function" ? new BroadcastChannel("assistant-draft-demo") : null;
let database;
let active;
let comparison;
let busy = false;

function paint(message) {
  session.disabled = editor.disabled = !active || busy;
  save.disabled = !active || busy || active.conflict || active.content === active.base.content;
  review.hidden = !active?.conflict;
  review.disabled = busy;
  keep.disabled = adopt.disabled = busy;
  if (!active) return;
  if (editor.value !== active.content) editor.value = active.content;
  byId("second-tab").href = "?session=" + encodeURIComponent(active.base.session);
  status.textContent = message ?? (active.conflict ? "另一個分頁已更新，請核對草稿。" :
    active.content !== active.base.content ? "有未儲存變更" : "已儲存版本 " + active.base.revision);
}

function mergeLatest(state, latest) {
  if (latest.revision <= state.base.revision) return;
  if (state.conflict || state.content !== state.base.content) {
    state.conflict = true;
  } else {
    state.base = latest;
    state.content = latest.content;
  }
}

async function refresh(key = active?.base.session) {
  if (!database || !sessions.has(key)) return;
  if (busy) {
    pending.add(key);
    return;
  }
  const state = sessions.get(key);
  const latest = await readDraft(database, key);
  if (busy) {
    pending.add(key);
    return;
  }
  mergeLatest(state, latest);
  if (active === state) paint();
}

function finish(message) {
  busy = false;
  paint(message);
  const queued = [...pending];
  pending.clear();
  for (const key of queued) refresh(key).catch(() => paint("無法同步草稿。"));
}

function acknowledge(snapshot) {
  active.base = snapshot;
  active.content = snapshot.content;
  active.conflict = false;
}

async function selectSession() {
  const key = session.value;
  let message;
  if (busy) return;
  busy = true;
  paint();
  try {
    const latest = await readDraft(database, key);
    if (!sessions.has(key)) sessions.set(key, { base: latest, content: latest.content, conflict: false });
    active = sessions.get(key);
    mergeLatest(active, latest);
  } catch {
    if (active) session.value = active.base.session;
    message = "無法讀取草稿。";
  } finally {
    finish(message);
  }
}

async function saveAt(revision, inReview = false) {
  if (busy) return;
  let message;
  busy = true;
  paint();
  try {
    const result = await writeDraft(database, active.base.session, revision, active.content);
    if (result.conflict) {
      active.conflict = true;
      if (inReview) showComparison(result.draft, "已儲存內容再次更新，請重新核對。");
    } else {
      acknowledge(result.draft);
      bus?.postMessage(result.draft.session);
      if (inReview) dialog.close();
    }
  } catch (error) {
    if (inReview) reviewStatus.textContent = "未能儲存草稿。" + error.message;
    else message = "未能儲存草稿。" + error.message;
  } finally {
    finish(message);
  }
}

function showComparison(snapshot, message = "") {
  comparison = snapshot;
  byId("saved-title").textContent = "已儲存版本 " + snapshot.revision;
  byId("editor-text").textContent = active.content || "（空白）";
  byId("saved-text").textContent = snapshot.content || "（空白）";
  reviewStatus.textContent = message;
  if (!dialog.open) dialog.showModal();
}

editor.addEventListener("input", () => {
  active.content = editor.value;
  paint();
});
session.addEventListener("change", selectSession);
save.addEventListener("click", () => saveAt(active.base.revision));
review.addEventListener("click", async () => {
  const state = active;
  try {
    const latest = await readDraft(database, state.base.session);
    if (state === active && !busy) showComparison(latest);
  } catch {
    paint("無法讀取已儲存草稿。");
  }
});
keep.addEventListener("click", () => saveAt(comparison.revision, true));
adopt.addEventListener("click", async () => {
  if (busy) return;
  busy = true;
  paint();
  try {
    const latest = await readDraft(database, comparison.session);
    if (latest.revision === comparison.revision) {
      acknowledge(latest);
      dialog.close();
    } else {
      showComparison(latest, "已儲存內容再次更新，請重新核對。");
    }
  } catch {
    reviewStatus.textContent = "無法讀取已儲存草稿。";
  } finally {
    finish();
  }
});

if (bus) bus.onmessage = ({ data }) => refresh(data).catch(() => paint("無法同步草稿。"));
addEventListener("focus", () => refresh().catch(() => paint("無法同步草稿。")));
addEventListener("beforeunload", event => {
  if ([...sessions.values()].some(state => state.conflict || state.content !== state.base.content)) event.preventDefault();
});

try {
  database = await openDrafts();
  await selectSession();
} catch {
  status.textContent = "無法開啟瀏覽器草稿儲存。";
}
