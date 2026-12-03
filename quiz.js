/* The questions half of a course block page.
   Each block page sets window.QUIZ_BLOCK and calls POM2_QUIZ.boot() when the
   Questions tab is first opened - the block JSON runs to hundreds of kilobytes,
   so nothing is fetched until it is asked for.

   This file is shared by every course in the portal, so the two things that
   differ between them arrive in QUIZ_BLOCK rather than being written here:

     store     the localStorage prefix, so one course cannot read or overwrite
               another's progress even though they are served from one origin
     families  the question sets shown in the rail, in the order they appear

   Both fall back to the PoM 2 values, which is what the pages carried before
   the portal held more than one course. */

(function () {
  "use strict";

  var BLOCK = window.QUIZ_BLOCK;
  var STORE_PREFIX = BLOCK.store || "nsq.v1.";

  /* One page, one block or all of them. A block page names itself; the term
     page names every block the course has and pools them into one bank. Every
     line below works off BLOCKS, so the pooled page is this engine with a
     longer list rather than a second copy of it - which is the whole reason
     the portal has one quiz.js and not four. */
  var BLOCKS = (BLOCK.blocks && BLOCK.blocks.length)
    ? BLOCK.blocks
    : [{ slug: BLOCK.slug, n: BLOCK.n, name: BLOCK.name,
         weeks: BLOCK.weeks, qv: BLOCK.qv }];
  var TERM = BLOCKS.length > 1;
  var BLOCK_NAME = Object.create(null);
  BLOCKS.forEach(function (b) { BLOCK_NAME[b.slug] = b.name; });

  /* Headings shift down one level on the pooled page, because the block name
     becomes the h2 that the question set used to be. */
  function hTag(level) { return "h" + (TERM ? level + 1 : level); }

  /* every family the course has is listed, empty ones included: an empty family
     is a visible gap in coverage, which is the point. */
  var FAMILIES = BLOCK.families || [
    {
      key: "workbook",
      name: "Pre-Clerkship Workbook",
      blurb: "The Pre-Clerkship Workbook (2023 edition), the student bank passed down through the Schulich classes of 2015-2025. It has a written key, but the key is peer-written and contains real errors. Every one found is flagged on the question."
    },
    {
      key: "reviews",
      name: "Schulich Reviews",
      blurb: "The Schulich Reviews sessions, both their practice questions and their summary content. TBD."
    }
  ];

  var QUESTIONS = [];
  var QMAP = Object.create(null);
  var progress = Object.create(null);
  /* true once sync.js has handed over the gated sets for a verified Western
     account (see boot); until then a gated set shows its sign-in prompt */
  var GATE_OPEN = false;
  /* Every facet holds a LIST of picked keys, and an empty list means "all" -
     not a key called "all". Week 1 and week 2 is a question people actually
     ask, and a single-valued filter cannot answer it. Empty-means-all is what
     keeps the "All weeks" row a clear button rather than a fifth checkbox
     that has to be kept mutually exclusive with the other four. */
  /* search is the one facet whose value is typed rather than picked, so it is
     a string, and the empty string is its "all" */
  /* lecture is set by a click in the weak-spot panel or by the button at the
     end of a note (#lecture= in the address), never picked from a dropdown,
     so it shows only as chips. A note can cover several lectures, so it holds
     a list like the others. */
  var filters = { status: [], block: [], family: [], week: [], tag: [], search: "",
                  lecture: [] };

  function isOn(name, k) { return filters[name].indexOf(k) !== -1; }

  function anyFilter() {
    return filters.status.length > 0 || filters.block.length > 0 ||
           filters.family.length > 0 || filters.week.length > 0 ||
           filters.tag.length > 0 || searchOn() || filters.lecture.length > 0;
  }

  /* View and Mode are two axes, deliberately independent. VIEW is how the
     questions are laid out; MODE is when the answer is allowed to appear. The
     pair that matters is paged + test - a block with a boundary and a submit -
     but neither implies the other: browsing one at a time and scrolling a
     tutor stream are both things people actually do. */
  var VIEW = "stream";          /* "stream" | "paged" */
  var MODE = "tutor";           /* "tutor"  | "test"  */
  var pageIdx = 0;

  /* A third axis, and bank order is the default for a reason: the stream reads
     week by week, which is the order the material was taught in. Shuffling is
     the other thing worth practising against - an exam does not ask five
     thyroid questions in a row, and knowing which lecture a question came
     from is half of some answers. So it sits beside View and Mode rather than
     being folded into Test, which draws WHICH questions and now leaves WHAT
     ORDER to this. */
  var ORDER = "bank";           /* "bank" | "shuffle" */
  var SHUFFLE = null;           /* qid -> its place in the shuffled deck */

  function shuffling() { return ORDER === "shuffle" && !!SHUFFLE; }

  /* A sat block is a lifecycle, not a toggle: drawn, sat, submitted, reviewed.
     Its answers stage HERE and are only written to the store on submit, so
     abandoning a block half-done leaves no trace - which is right, because you
     did not answer those questions. Drawing a block never erases what you
     already had. */
  var TEST = { size: 20, ids: null, picks: Object.create(null),
               submitted: false, poolN: 0, asked: 0,
               /* minutes asked for, and the wall-clock instant that becomes.
                  Off by default: a sat block is worth practising under time,
                  but imposing one on someone drilling twenty questions is not
                  what they asked for. */
               limit: 0, deadline: null };

  var TICK = null;

  function stopTick() {
    if (TICK) { clearInterval(TICK); TICK = null; }
  }

  function clockText(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2);
  }

  /* label and total lookups, filled in by buildBar: the applied-filter line
     needs a filter's human name, and a family's block total is what tells an
     empty coverage gap ("none") apart from one the filters emptied ("0"). */
  var FAM_TOTAL = Object.create(null);
  var FAM_NAME = Object.create(null);
  var WEEK_LABEL = Object.create(null);
  var TAG_LABEL = Object.create(null);
  var STATUS_LABEL = Object.create(null);
  var RESET_SHOWN_IDLE = null;
  var storeWritable = true;

  /* every section's children in the order buildStream made them, which is how
     a shuffled stream gets put back without rebuilding a card */
  var HOME = [];

  function byId(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* ---------- the store ---------- */

  function sanitize(qid, data) {
    var q = QMAP[qid];
    if (!q || !data || typeof data !== "object") return null;
    return {
      qid: qid,
      source: q.source,
      family: q.family,
      lecture: q.lecture,
      week: q.week === null ? 0 : q.week,
      status: (data.status === "correct" || data.status === "wrong") ? data.status : null,
      flagged: data.flagged === true,
      firstTryCorrect: typeof data.firstTryCorrect === "boolean" ? data.firstTryCorrect : null,
      attempts: Array.isArray(data.attempts)
        ? data.attempts.filter(function (a) { return a && typeof a === "object"; }).slice(-50)
        : [],
      lastTs: typeof data.lastTs === "number" ? data.lastTs : 0
    };
  }

  /* Progress stays keyed per BLOCK, one localStorage entry each, and the
     pooled page reads and writes those same entries rather than a sixth of
     its own. Answer a question on the term page and the block page already
     has it: there is nothing to migrate, nothing to merge, and no second
     copy of an answer that could disagree with the first. */
  function storeKey(slug) { return STORE_PREFIX + slug; }

  function load() {
    BLOCKS.forEach(function (b) {
      var raw = null;
      try { raw = window.localStorage.getItem(storeKey(b.slug)); }
      catch (e) { storeWritable = false; return; }
      if (!raw) return;
      var parsed;
      try { parsed = JSON.parse(raw); }
      catch (e) { return; }
      if (!parsed || typeof parsed !== "object") return;
      Object.keys(parsed).forEach(function (qid) {
        var rec = sanitize(qid, parsed[qid]);
        if (rec) progress[qid] = rec;
      });
    });
  }

  /* The records in memory that belong to one block. save() files them under
     that block's key and everyBlock() exports them under its slug. */
  function recordsOf(slug) {
    var mine = Object.create(null);
    Object.keys(progress).forEach(function (qid) {
      var q = QMAP[qid];
      if (q && q.block === slug) mine[qid] = progress[qid];
    });
    return mine;
  }

  /* BLOCKS holds the blocks this page runs. On the pooled page BLOCK.slug is
     "term", which is a page and not one of them. */
  function onThisPage(slug) {
    return BLOCKS.some(function (b) { return b.slug === slug; });
  }

  /* Given a slug, writes that one block. Without one, all of them - which is
     what a restore needs and what a single answer must not do, or every tick
     on the term page would re-serialise fifteen hundred records five times. */
  function save(slug) {
    if (!storeWritable) return;
    var want = slug ? [slug] : BLOCKS.map(function (b) { return b.slug; });
    want.forEach(function (s) {
      var mine = recordsOf(s);
      try { window.localStorage.setItem(storeKey(s), JSON.stringify(mine)); }
      catch (e) {
        storeWritable = false;
        note("Progress could not be saved - the browser refused to write to local storage. Every question still works, but nothing is being kept.");
      }
    });
    syncTouch();
  }

  /* sync.js, when the reader has signed in, sends what changed a little
     later; without it, or signed out, this does nothing */
  function syncTouch() {
    try { if (window.PORTAL_SYNC) window.PORTAL_SYNC.touch(); }
    catch (e) { /* sync is extra: a failure there must never stop a save */ }
  }

  function note(text) {
    var n = byId("storenote");
    n.hidden = false;
    n.textContent = text;
  }

  /* ---------- progress model ---------- */

  function rec(qid) { return progress[qid] || null; }

  function stateOf(qid) {
    var r = rec(qid);
    if (!r || (r.status !== "correct" && r.status !== "wrong")) return "unseen";
    return r.status;
  }

  function isStarred(qid) { var r = rec(qid); return !!(r && r.flagged === true); }

  function attemptsOf(qid) {
    var r = rec(qid);
    return (r && Array.isArray(r.attempts)) ? r.attempts : [];
  }

  function chosenOf(qid) {
    var a = attemptsOf(qid);
    if (!a.length) return null;
    var c = a[a.length - 1].chosen;
    return typeof c === "string" ? c.split("+").filter(Boolean) : null;
  }

  function persist(qid, patch) {
    if (patch.attempt && isDue(qid)) DUE_SEEN[qid] = true;
    var prev = progress[qid] || {}, q = QMAP[qid];
    var next = {
      qid: qid,
      source: q.source,
      family: q.family,
      lecture: q.lecture,
      week: q.week === null ? 0 : q.week,
      status: patch.status !== undefined ? patch.status : (prev.status || null),
      flagged: patch.flagged !== undefined ? patch.flagged : (prev.flagged === true),
      firstTryCorrect: (typeof prev.firstTryCorrect === "boolean") ? prev.firstTryCorrect : null,
      attempts: Array.isArray(prev.attempts) ? prev.attempts.slice(-49) : [],
      lastTs: Date.now()
    };
    if (patch.attempt) {
      if (next.firstTryCorrect === null) next.firstTryCorrect = patch.attempt.correct;
      next.attempts = next.attempts.concat([patch.attempt]);
    }
    progress[qid] = next;
    save(q.block);
    paintQuestion(qid);
    paintStats();
    setAnchor(qid);
  }

  function forget(qid) { forgetMany([qid]); }

  /* ---------- the review queue ---------- */

  /* A question you got wrong comes back: the day after, then three days after
     you next get it right, then seven, then twenty-one, and after four right
     in a row it leaves the queue. Wrong again starts it over. These are the
     Leitner boxes Anki users already trust, run on the attempts the store
     has always kept, so a progress file from before this shipped already has
     a queue and nothing needs migrating.

     Whole days, in the reader's own time zone: something answered at 11 pm
     is due the next calendar day, not twenty-four hours later. A question
     never got wrong is not in the queue at all - it is the bank's job to
     find those, and Unseen already does. Mirrored in portal.js for the badge
     on the block pages, which cannot load this file. */
  var REVIEW_DAYS = [1, 3, 7, 21];
  var DAY_MS = 864e5;
  /* qids answered while due in this visit: they stay in the Due filter until
     the page is left, so a question does not vanish under your cursor the
     moment you answer it */
  var DUE_SEEN = Object.create(null);

  function midnight(ts) {
    var d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /* { at: the day it is due, as a midnight timestamp } or null when the
     question is not in the queue */
  function reviewOf(qid) {
    var q = QMAP[qid];
    if (!q || q.unscorable || !onCurriculum(q)) return null;
    var atts = attemptsOf(qid), lastWrong = -1;
    for (var i = atts.length - 1; i >= 0; i--) {
      if (atts[i] && atts[i].correct === false) { lastWrong = i; break; }
    }
    if (lastWrong === -1) return null;
    var streak = atts.length - 1 - lastWrong;
    if (streak >= REVIEW_DAYS.length) return null;
    var last = atts[atts.length - 1];
    if (!last || typeof last.ts !== "number") return null;
    /* noon before midnight, so a daylight-saving day of 23 or 25 hours
       still lands on the right date */
    return { at: midnight(midnight(last.ts) + REVIEW_DAYS[streak] * DAY_MS + DAY_MS / 2),
             step: streak };
  }

  function isDue(qid) {
    var r = reviewOf(qid);
    return !!r && r.at <= Date.now();
  }

  /* due now, and how many more fall due in the next week */
  function queueCounts() {
    var now = Date.now(), week = midnight(now) + 8 * DAY_MS, due = 0, soon = 0;
    QUESTIONS.forEach(function (q) {
      var r = reviewOf(q.qid);
      if (!r) return;
      if (r.at <= now) due++;
      else if (r.at < week) soon++;
    });
    return { due: due, soon: soon };
  }

  /* ---------- crossed-out options ---------- */

  /* qid -> { letter: true } for options the reader has ruled out. A scratch
     mark like the pencil line on a paper exam, so it lives in memory only:
     it is not progress, and a reload starts the question clean. */
  var STRUCK = Object.create(null);

  function isStruck(qid, letter) {
    return !!(STRUCK[qid] && STRUCK[qid][letter]);
  }

  function strike(qid, letter) {
    var s = STRUCK[qid] || (STRUCK[qid] = Object.create(null));
    if (s[letter]) delete s[letter]; else s[letter] = true;
    paintQuestion(qid);
  }

  /* One pass, one write per block touched. Clearing what is shown on the
     pooled page can mean a thousand questions, and the old one-at-a-time
     forget wrote the whole store back on every single one of them. */
  function forgetMany(ids) {
    if (!ids.length) return;
    var touched = Object.create(null);
    ids.forEach(function (qid) {
      var q = QMAP[qid];
      if (q) touched[q.block] = 1;
      delete progress[qid];
      delete STRUCK[qid];
    });
    noteResets(ids);
    Object.keys(touched).forEach(function (slug) { save(slug); });
    ids.forEach(paintQuestion);
    paintStats();
    if (ANCHOR && ids.indexOf(ANCHOR) !== -1) {
      ANCHOR = null; RESUMING = false; paintPos();
    }
  }

  /* A cleared question has no record left, so nothing about it could tell
     another device to clear its copy too: synced, the old answer would just
     come back. The time of each clear is kept instead, and sync.js drops a
     record answered at or before it. Kept signed in or not, so a clear made
     before signing in still counts once the reader does. */
  var RESET_KEY = "reset:" + STORE_PREFIX;
  function noteResets(ids) {
    try {
      var raw = window.localStorage.getItem(RESET_KEY), map = null, now = Date.now();
      try { map = raw ? JSON.parse(raw) : null; } catch (e) { map = null; }
      if (!map || typeof map !== "object" || Array.isArray(map)) map = {};
      ids.forEach(function (qid) { map[qid] = now; });
      window.localStorage.setItem(RESET_KEY, JSON.stringify(map));
    } catch (e) { /* storage refused: forgetMany's own save says so */ }
  }

  /* ---------- memos ---------- */

  /* A memo is the learner's own note on one question. It is kept apart from
     progress on purpose: forgetMany deletes whole records, sanitize and
     persist rebuild them from a fixed list of fields, and restore merges them
     by the time of the last answer. A memo inside the record would be erased
     by a reset, dropped by an older cached copy of this file, and overwritten
     by an import whose answer happened to be newer. Its key must not begin
     with STORE_PREFIX either, or everyBlock() would export it as a block. */
  var MEMO_KEY = "memo:" + STORE_PREFIX;
  var MEMO_MAX = 2000;
  var memos = Object.create(null);   // qid -> text, for memos that have text
  var memoReadable = true;

  function memoEntryOk(e) {
    return !!e && typeof e === "object" && typeof e.t === "string" &&
           typeof e.ts === "number" && isFinite(e.ts);
  }

  /* A local edit always wins for its own question. Stamping it one past what
     is stored, when the clock says otherwise, stops a device whose clock is
     behind from writing a save that every later merge would treat as older
     than the thing it replaced. */
  function memoStamp(prev, now) {
    return memoEntryOk(prev) ? Math.max(now, prev.ts + 1) : now;
  }

  /* Import is the one place newer-wins applies: a file is a copy of the past,
     so a memo here that is newer than the file's was written since. A
     tombstone ({t: ""}) merges like any memo, which is what stops an old
     backup bringing back a note the learner deleted. */
  function memoMerge(store, items, known) {
    var changed = 0, restored = 0, stored = 0;
    Object.keys(items || {}).forEach(function (qid) {
      var inc = items[qid];
      if (!known(qid) || !memoEntryOk(inc)) return;
      var have = store.memos[qid];
      if (memoEntryOk(have) && have.ts >= inc.ts) return;
      store.memos[qid] = { t: inc.t.slice(0, MEMO_MAX), ts: inc.ts };
      /* a tombstone for a note that was never here is still kept, so a later
         file cannot bring the note back, but it is no news to the learner */
      stored++;
      if (inc.t || (memoEntryOk(have) && have.t)) changed++;
      if (inc.t) restored++;
    });
    return { changed: changed, restored: restored, stored: stored };
  }

  /* The stored object as it is, not as this page understands it: a save
     patches one entry and writes the rest back untouched, so entries the
     loader ignored (a later version's fields, a retired question's memo)
     survive. Throws if the browser will not read storage at all. */
  function readMemoStore() {
    var raw = window.localStorage.getItem(MEMO_KEY), parsed = null;
    if (raw) {
      try { parsed = JSON.parse(raw); }
      catch (e) { parsed = null; }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) parsed = { v: 1, memos: {} };
    if (!parsed.memos || typeof parsed.memos !== "object" || Array.isArray(parsed.memos)) parsed.memos = {};
    return parsed;
  }

  function writeMemoStore(store) {
    window.localStorage.setItem(MEMO_KEY, JSON.stringify(store));
    syncTouch();
  }

  function loadMemos() {
    memos = Object.create(null);
    var store;
    try { store = readMemoStore(); }
    catch (e) { memoReadable = false; return; }
    Object.keys(store.memos).forEach(function (qid) {
      var m = store.memos[qid];
      /* a tombstone and a malformed entry alike show nothing; a long one is
         cut for display only, and never written back cut */
      if (memoEntryOk(m) && m.t) memos[qid] = m.t.slice(0, MEMO_MAX);
    });
  }

  function hasMemo(qid) { return !!memos[qid]; }

  function memoText(qid) { return memos[qid] || ""; }

  /* Read, patch the one question, write. Re-reading first is what keeps two
     tabs on the same bank from erasing each other's memos. Text that is
     empty once trimmed is a delete, kept as a tombstone. On a refusal the
     copy in memory is left as it was and the caller is told. */
  function writeMemo(qid, text) {
    var t = String(text || "");
    if (!t.trim()) t = "";
    t = t.slice(0, MEMO_MAX);
    try {
      var store = readMemoStore();
      store.memos[qid] = { t: t, ts: memoStamp(store.memos[qid], Date.now()) };
      writeMemoStore(store);
    } catch (e) { return false; }
    if (t) memos[qid] = t; else delete memos[qid];
    return true;
  }

  /* for the backup file: every entry that reads as one, tombstones included */
  function exportMemos() {
    var items = {};
    try {
      var store = readMemoStore();
      Object.keys(store.memos).forEach(function (qid) {
        var m = store.memos[qid];
        if (memoEntryOk(m)) items[qid] = { t: m.t, ts: m.ts };
      });
    } catch (e) { /* unreadable: the file carries no memos */ }
    return { store: STORE_PREFIX, items: items };
  }

  /* one read-merge-write for a whole file's memos; null if storage refused */
  function importMemos(items) {
    var res;
    try {
      var store = readMemoStore();
      res = memoMerge(store, items, function (qid) { return !!QMAP[qid]; });
      if (res.stored) writeMemoStore(store);
    } catch (e) { return null; }
    if (res.changed) loadMemos();
    return res;
  }

  /* ---------- mode helpers ---------- */

  /* The single gate on showing an answer. In tutor mode an answered question
     reveals at once - that is the whole value of the written rationales. In a
     sat block the pick is held and nothing is shown until submit; revealing
     early would make it a tutor stream with extra steps. */
  function revealOk() { return MODE !== "test" || TEST.submitted; }

  /* 155 of the questions in the banks cannot be auto-marked: free text,
     matching, and the ones whose source gives no defensible key. They are
     fine in a tutor stream, where you mark yourself. A sat block that
     silently fails to score a fifth of itself is not a score, so blocks are
     drawn from the gradable ones only. */
  function gradable(q) {
    if (q.unscorable) return false;
    /* a pairing carries its key in pairs.items, not in correct[] */
    if (q.kind === "pairing") return !!(q.pairs && q.pairs.items && q.pairs.items.length);
    return !q.free && Array.isArray(q.correct) && q.correct.length > 0;
  }

  /* ---------- pairing ---------- */

  /* The right-hand choices, deterministically shuffled by qid. Deterministic
     because a fresh shuffle on every repaint would move the options under the
     cursor; shuffled because presenting them in answer order gives the whole
     thing away. */
  function pairChoices(q) {
    var seen = Object.create(null), out = [];
    q.pairs.items.forEach(function (it) {
      if (!seen[it.right]) { seen[it.right] = 1; out.push(it.right); }
    });
    var h = 2166136261;
    for (var i = 0; i < q.qid.length; i++) {
      h ^= q.qid.charCodeAt(i);
      h = (h * 16777619) >>> 0;
    }
    for (var j = out.length - 1; j > 0; j--) {
      h = (h * 1103515245 + 12345) >>> 0;
      var k = h % (j + 1), t = out[j];
      out[j] = out[k]; out[k] = t;
    }
    return out;
  }

  /* the choice index each row should be carrying */
  function pairKey(q) {
    var choices = pairChoices(q);
    return q.pairs.items.map(function (it) { return choices.indexOf(it.right); });
  }

  function pairIsRight(q, picks) {
    var want = pairKey(q);
    return picks.length === want.length && want.every(function (v, i) { return picks[i] === v; });
  }

  /* picks restored from the store; -1 is a row left alone */
  function pairStored(qid) {
    var q = QMAP[qid];
    if (!q || q.kind !== "pairing") return null;
    var a = attemptsOf(qid);
    if (!a.length) return null;
    var c = a[a.length - 1].chosen;
    if (typeof c !== "string") return null;
    return c.split("|").map(function (x) { var n = parseInt(x, 10); return isNaN(n) ? -1 : n; });
  }

  function pairReadRows(art) {
    return [].map.call(art.querySelectorAll("select.ps"), function (sel) {
      return sel.value === "" ? -1 : parseInt(sel.value, 10);
    });
  }

  function buildPairing(q, art) {
    var choices = pairChoices(q);
    var wrap = el("div", "pairing");

    var head = el("div", "pair-row pair-head");
    head.appendChild(el("span", "pl", q.pairs.leftLabel || "Item"));
    head.appendChild(el("span", "pr", q.pairs.rightLabel || "Match"));
    wrap.appendChild(head);

    q.pairs.items.forEach(function (it, i) {
      var row = el("div", "pair-row");
      row.dataset.i = String(i);
      row.appendChild(el("span", "pl", it.left));
      var right = el("span", "pr");
      var sel = document.createElement("select");
      sel.className = "ps";
      sel.dataset.i = String(i);
      sel.setAttribute("aria-label", "Match for " + it.left);
      var blank = document.createElement("option");
      blank.value = "";
      blank.textContent = "Choose\u2026";
      sel.appendChild(blank);
      choices.forEach(function (c, ci) {
        var o = document.createElement("option");
        o.value = String(ci);
        o.textContent = c;
        sel.appendChild(o);
      });
      sel.addEventListener("change", function () { onPairChange(q, art); });
      right.appendChild(sel);
      right.appendChild(el("span", "pmark"));
      row.appendChild(right);
      wrap.appendChild(row);
    });
    return wrap;
  }

  /* While a block is being sat the rows stage like any other pick. In tutor
     mode nothing is graded until Check, so a half-filled grid is not an
     answer and does not get written through. */
  function onPairChange(q, art) {
    var picks = pairReadRows(art);
    if (staging()) {
      TEST.picks[q.qid] = picks;
      paintTest();
    }
    var check = art.querySelector('[data-role="check"]');
    if (check) check.disabled = picks.indexOf(-1) !== -1;
  }

  function submitPairing(q, art) {
    if (staging()) return;
    var picks = pairReadRows(art);
    if (picks.indexOf(-1) !== -1) return;
    var right = pairIsRight(q, picks);
    persist(q.qid, {
      status: right ? "correct" : "wrong",
      attempt: { ts: Date.now(), chosen: picks.join("|"), correct: right }
    });
  }

  function testChosen(qid) {
    var v = TEST.picks[qid];
    return Array.isArray(v) ? v : [];
  }

  function staging() { return MODE === "test" && !TEST.submitted; }

  /* ---------- build one question ---------- */

  var KIND_LABEL = { matching: "matching", pairing: "matching", short: "short answer", broken: "unscorable" };

  /* ---------- where a question came from ---------- */

  /* Not every set knows its lecture. The FoM and PoM 1 banks file by week, so
     each of their questions carries the SET's name where a lecture would go,
     and a HippoNotes chapter covers a whole week and names that week. Printing
     either back as "the lecture to review" would be a promise the data cannot
     keep.

     A lecture earns its place on the line only when it says something the week
     heading has not already said. What makes a set's label detectable without a
     hand-kept list is that every question in that block and set carries it: a
     real lecture name never does. */
  var LABEL = null;

  function setLabels() {
    if (LABEL) return LABEL;
    LABEL = Object.create(null);
    var only = Object.create(null);
    QUESTIONS.forEach(function (q) {
      var k = q.block + "\u0000" + q.family;
      if (only[k] === undefined) only[k] = q.lecture;
      else if (only[k] !== q.lecture) only[k] = null;
    });
    Object.keys(only).forEach(function (k) { if (only[k]) LABEL[only[k]] = true; });
    return LABEL;
  }

  /* A review entry names a week and a lecture number but not a block. Weeks
     are numbered once across a course and the bank already carries each
     block's span, so the block follows from the week. That is also what joins
     a question filed under one block to a lecture taught in another - the
     Infection & Immunity questions on vaccines review a week 4 lecture, and
     week 4 is Principles & Development. */
  function blockForWeek(w) {
    var n = parseInt(w, 10);
    if (isNaN(n)) return null;
    for (var i = 0; i < BLOCKS.length; i++) {
      /* "1–4" with an en dash as the builder writes it, or "9" for a block
         one week long; a plain hyphen is accepted so a hand-edited config
         cannot silently break the join */
      var span = String(BLOCKS[i].weeks || "").split(/[–—-]/);
      var lo = parseInt(span[0], 10), hi = parseInt(span[span.length - 1], 10);
      if (isNaN(hi)) hi = lo;
      if (!isNaN(lo) && n >= lo && n <= hi) return BLOCKS[i].slug;
    }
    return null;
  }

  /* The id the notes file gives the lecture: <block>-w<week>-<number>, the
     number whole ("05") or a split lecture's part ("05.2"). An in-class
     session carries no number and resolves to nothing; the line still names
     it, it just cannot be opened. */
  function noteIdFor(r) {
    if (!r || !/^\d+(\.\d+)?$/.test(String(r.n || ""))) return null;
    var slug = blockForWeek(r.w);
    return slug ? slug + "-w" + r.w + "-" + r.n : null;
  }

  /* The lectures tools/review_lectures.py resolved this question to, as the
     place to go rather than the place it was filed. Where those disagree the
     LECTURE's week wins: a question filed under week 5 whose material is
     taught in week 4 should send you to week 4, and several hundred of them
     do exactly that.

     The shape is one run per week, each run the lectures that share it, so
     the common case - one lecture, or two from the same week - reads as one
     location: "Week 13 · 05 - X, 06 - Y". The text and the buttons are
     both built from this, so they cannot disagree. */
  function reviewParts(q) {
    var runs = [], last = null;
    (q.review || []).forEach(function (r) {
      var id = noteIdFor(r);
      var item = { n: r.n, t: r.t, name: (r.n ? r.n + " - " : "") + r.t,
                   id: id, slug: id ? blockForWeek(r.w) : null };
      if (r.w !== last) {
        runs.push({ w: r.w, items: [item] });
        last = r.w;
      } else {
        runs[runs.length - 1].items.push(item);
      }
    });
    return runs;
  }

  /* Nothing resolved: the week is all there is, and saying so plainly beats
     naming a lecture the data does not actually know. Used only when the
     question has no review entries; those are drawn by buildWhere. */
  function whereFrom(q) {
    var parts = [];
    if (TERM) parts.push(BLOCK_NAME[q.block] || q.block);
    parts.push(q.weekLabel ||
      (q.week === null ? "No week" : "Week " + q.week));
    var lec = q.lecture;
    if (lec && !setLabels()[lec] && lec !== BLOCK_NAME[q.block] &&
        parts.join(" ").toLowerCase().indexOf(lec.toLowerCase()) === -1) {
      parts.push(lec);
    }
    return parts.join(" \u00b7 ");
  }

  /* Each lecture on the line opens its note, so the line is built from the
     same runs the text was, with a button where a lecture resolved and plain
     text where it did not. A browser with no <dialog> gets a link to the
     note on its block page instead: the same note, one page over. */
  var DIALOG_OK = !!window.HTMLDialogElement;

  function noteUrl(it) { return it.slug + ".html#n-" + it.id; }

  function lectureLink(it, w) {
    if (!DIALOG_OK) {
      var a = el("a", "sw-lec", it.name);
      a.href = noteUrl(it);
      return a;
    }
    var b = el("button", "sw-lec", it.name);
    b.type = "button";
    b.title = "Open this lecture's note";
    b.addEventListener("click", function () { openNote(it, w, b); });
    return b;
  }

  function buildWhere(q) {
    var sw = el("span", "sw");
    var runs = reviewParts(q);
    if (!runs.length) {
      sw.textContent = whereFrom(q);
      return sw;
    }
    if (TERM) sw.appendChild(document.createTextNode((BLOCK_NAME[q.block] || q.block) + " \u00b7 "));
    runs.forEach(function (run, i) {
      if (i) sw.appendChild(document.createTextNode("  +  "));
      sw.appendChild(document.createTextNode("Week " + run.w + " \u00b7 "));
      run.items.forEach(function (it, j) {
        if (j) sw.appendChild(document.createTextNode(", "));
        sw.appendChild(it.id ? lectureLink(it, run.w) : document.createTextNode(it.name));
      });
    });
    return sw;
  }

  /* ---------- terms in the explanation ---------- */

  /* tools/note_links.py found, in each explanation, the terms a lecture note
     sets in bold, and listed them as [text, block, lecture id, week, the
     note's bold]. The first time each text appears it becomes a link to that
     note: on its block page without <dialog>, else opened in place and
     scrolled to the term. The explanation's own HTML is never edited, so a
     term that cannot be found is simply left as text. */
  var TERM_SKIP = /^(A|BUTTON|CODE|SUP|SUB|MARK)$/;

  function linkTerms(root, q) {
    var list = q.noteTerms;
    if (!list || !list.length || !document.createTreeWalker) return;
    try {
      list.forEach(function (t) {
        if (!t || typeof t[0] !== "string" || !t[1] || !t[2]) return;
        var hit = findText(root, t[0]);
        if (!hit) return;
        var node = hit.node.splitText(hit.at);
        node.splitText(t[0].length);
        var it = { slug: t[1], id: t[2], name: t[4] || t[0] };
        var a = el("a", "kt");
        a.href = noteUrl(it);
        a.title = "Open the note on " + (t[4] || t[0]);
        node.parentNode.replaceChild(a, node);
        a.appendChild(node);
        if (DIALOG_OK) {
          a.addEventListener("click", function (e) {
            if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            openNote(it, t[3], a, t[4] || t[0]);
          });
        }
      });
    } catch (e) { /* a card without its links is still a whole card */ }
  }

  /* The first whole-word occurrence of text in root's prose. */
  function findText(root, text) {
    var walk = document.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, null, false);
    var n, word = /[A-Za-z0-9]/;
    while ((n = walk.nextNode())) {
      var skip = false;
      for (var p = n.parentNode; p && p !== root; p = p.parentNode) {
        if (TERM_SKIP.test(p.nodeName)) { skip = true; break; }
      }
      if (skip) continue;
      var v = n.nodeValue, from = 0, at;
      while ((at = v.indexOf(text, from)) !== -1) {
        if (!word.test(v.charAt(at - 1) || " ") && !word.test(v.charAt(at + text.length) || " ")) {
          return { node: n, at: at };
        }
        from = at + 1;
      }
    }
    return null;
  }

  /* In an open note, the bold that is the term: marked, and scrolled to a
     third of the way down so what defines it shows beneath. */
  function showTerm(body, term) {
    var want = String(term).toLowerCase(), best = null;
    var strip = function (s) { return s.replace(/\s+/g, " ").replace(/^[\s.,:;()\[\]\u2013\u2014-]+|[\s.,:;()\[\]\u2013\u2014-]+$/g, "").toLowerCase(); };
    var bold = body.querySelectorAll("strong");
    for (var i = 0; i < bold.length && !best; i++) {
      if (strip(bold[i].textContent) === want) best = bold[i];
    }
    if (!best) return;
    best.classList.add("kt-hit");
    var hit = best, held = true;
    var place = function () {
      if (!held || !hit.isConnected) return;
      /* a wide table scrolls sideways inside the note: bring the term in */
      for (var box = hit.parentNode; box && box !== body; box = box.parentNode) {
        if (box.scrollWidth > box.clientWidth + 1) {
          var dx = hit.getBoundingClientRect().left - box.getBoundingClientRect().left;
          box.scrollLeft = Math.max(0, box.scrollLeft + dx - box.clientWidth / 3);
        }
      }
      var top = hit.getBoundingClientRect().top - body.getBoundingClientRect().top;
      body.scrollTop = Math.max(0, body.scrollTop + top - body.clientHeight / 3);
    };
    place();
    /* figures above the term load after this and push it down; follow it
       until they have, or until the reader scrolls for themselves */
    var letGo = function () { held = false; };
    ["wheel", "touchstart", "keydown", "mousedown"].forEach(function (ev) {
      body.addEventListener(ev, letGo, { once: true, passive: true });
    });
    Array.prototype.forEach.call(body.querySelectorAll("img"), function (img) {
      if (!img.complete) img.addEventListener("load", place, { once: true });
    });
    setTimeout(letGo, 4000);
  }

  /* ---------- the note dialog ---------- */

  /* One lecture's note, read without leaving the question. The dialog is
     built by script on first use rather than by the page template, so a page
     cached from before it shipped gets it too, and a browser that lacks
     <dialog> never builds it - its review lines are links instead. */
  var DLG = null;
  var NOTES = Object.create(null);   // block slug -> promise of {lecture id -> lecture}
  var OPENING = 0;                   // which click the load in flight belongs to
  /* the button that opened the dialog, kept so focus can be handed back
     explicitly: the native restore only works if the button held focus, and
     Safari never focuses a button on click */
  var OPENER = null;

  function ensureDialog() {
    if (DLG) return DLG;
    var d = el("dialog", "notedlg");
    d.setAttribute("aria-labelledby", "notedlg-title");

    var head = el("div", "notedlg-head");
    var text = el("div", "notedlg-text");
    text.appendChild(el("p", "eyebrow notedlg-where"));
    var h = el("h2");
    h.id = "notedlg-title";
    text.appendChild(h);
    text.appendChild(el("a", "notedlg-full", "Open on the block page"));
    head.appendChild(text);
    var x = el("button", "notedlg-close", "\u00d7");
    x.type = "button";
    x.title = "Close (Esc)";
    x.setAttribute("aria-label", "Close");
    x.addEventListener("click", function () { d.close(); });
    head.appendChild(x);
    d.appendChild(head);
    d.appendChild(el("div", "notedlg-body"));

    /* the backdrop is the dialog's own box outside its children, so a click
       whose target is the dialog itself is a click on the backdrop */
    d.addEventListener("click", function (e) { if (e.target === d) d.close(); });
    d.addEventListener("close", function () {
      document.body.classList.remove("has-dialog");
      d.querySelector(".notedlg-body").innerHTML = "";
      if (OPENER && OPENER.focus) OPENER.focus();
      OPENER = null;
    });
    document.body.appendChild(d);
    DLG = d;
    return d;
  }

  /* One request per block per page, kept for the session. A failed load is
     forgotten, so the next click tries again rather than repeating the error. */
  function fetchNotes(slug) {
    if (NOTES[slug]) return NOTES[slug];
    var b = null;
    BLOCKS.forEach(function (x) { if (x.slug === slug) b = x; });
    var p = fetch("data/notes/" + slug + ".json" + (b && b.nv ? "?v=" + b.nv : ""))
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (data) {
        var map = Object.create(null);
        ((data && data.weeks) || []).forEach(function (w) {
          (w.lectures || []).forEach(function (l) {
            // a roster can repeat an id; the first one is the one the block page shows too
            if (l.id && !map[l.id]) map[l.id] = l;
          });
        });
        return map;
      });
    p.then(null, function () { delete NOTES[slug]; });
    NOTES[slug] = p;
    return p;
  }

  function fillState(body, text, it) {
    body.innerHTML = "";
    var p = el("p", "notedlg-state", text + " ");
    var a = el("a", null, "Open the block page");
    a.href = noteUrl(it);
    p.appendChild(a);
    body.appendChild(p);
  }

  function openNote(it, w, from, term) {
    var d = ensureDialog();
    var where = d.querySelector(".notedlg-where"), title = byId("notedlg-title"),
        full = d.querySelector(".notedlg-full"), body = d.querySelector(".notedlg-body");
    var token = ++OPENING;
    OPENER = from || null;

    where.textContent = (BLOCK_NAME[it.slug] || it.slug) + (w != null ? " \u00b7 Week " + w : "");
    title.textContent = it.name;
    full.href = noteUrl(it);
    body.innerHTML = "";
    body.appendChild(el("p", "notedlg-state", "Loading\u2026"));
    document.body.classList.add("has-dialog");
    if (!d.open) d.showModal();
    body.scrollTop = 0;

    fetchNotes(it.slug).then(function (map) {
      if (token !== OPENING) return;      // a later click owns the dialog now
      var lec = map[it.id];
      if (!lec) { fillState(body, "This lecture is not in the block's roster.", it); return; }
      /* written up under a neighbour's heading: show that note, under its title */
      var target = lec.coveredBy ? map[lec.coveredBy.key] : lec;
      var shared = window.PORTAL_NOTES;
      if (!shared || !target || target.hasNote !== true) {
        fillState(body, "No note yet for this lecture.", it);
        return;
      }
      title.textContent = (target.num ? target.num + " \u00b7 " : "") + shared.coveredTitle(target);
      body.innerHTML = "";
      body.appendChild(shared.build(target, { block: BLOCK_NAME[it.slug] || it.slug, slug: it.slug, onPrint: null }));
      shared.drawPathways(body);
      body.scrollTop = 0;
      if (term) showTerm(body, term);
    }, function () {
      if (token !== OPENING) return;
      fillState(body, "The note could not be loaded.", it);
    });
  }

  /* ---------- the report button ---------- */

  /* The dialog is portal.js's, shared with the notes; a question hands it
     the fields that name it and its stem to show. */
  function reportButton(q) {
    return window.PORTAL_REPORT.button({
      kind: "question",
      id: q.qid,
      where: (BLOCK.course ? BLOCK.course + " \u00b7 " : "") +
             (BLOCK_NAME[q.block] || BLOCK.name) + " \u00b7 " + q.qid,
      preview: plainText(q.stem || ""),
      fields: {
        course: BLOCK.dir || "", block: q.block || BLOCK.slug,
        qid: q.qid, num: String(q.num), family: q.family || ""
      }
    });
  }

  /* ---------- the memo on a card ---------- */

  var MEMO_DELAY = 600;       // ms after the last keystroke before a save
  var MEMO_COUNT_AT = 1800;   // the character count appears past this
  /* qid -> that card's flush, for an edit not saved yet. A refused save stays
     here, so the next edit, blur or hide tries again. */
  var MEMO_PENDING = Object.create(null);

  /* Browsers without field-sizing (iOS Safari before 26.2, Firefox before
     152) do not grow a textarea with its text. There the box is sized from
     its scrollHeight; a guess from the character count fell short at phone
     width, where about 38 characters fit a line. Checked once. */
  var FIELD_SIZING = !!(window.CSS && CSS.supports && CSS.supports("field-sizing", "content"));
  function memoFit(ta) {
    if (FIELD_SIZING) return;
    ta.style.height = "auto";
    /* a box built off-page or inside a hidden answer measures 0 here; the
       observer in openMemo fits it again when it is first laid out. The
       border is added because the box is border-sized. */
    if (ta.scrollHeight) ta.style.height = (ta.scrollHeight + ta.offsetHeight - ta.clientHeight) + "px";
  }

  /* shown when the count is, which is rare: formatted once, not per card */
  var MEMO_MAX_TEXT = MEMO_MAX.toLocaleString("en-CA");

  /* A memo's own repaint. It never goes through paintQuestion, which sets
     "revealed" from the stored answer: a free question opened with Show
     answer and no verdict has none, so a paintQuestion would fold the answer
     shut with the learner's cursor still in the box. */
  function paintMemo(qid) {
    var art = byId("q-" + qid);
    if (art) {
      var tag = art.querySelector(".has-memo");
      if (tag) tag.hidden = !hasMemo(qid);
    }
    paintBar();
  }

  /* every edit still inside its 600 ms, saved now: the page is going away */
  function flushMemos() {
    Object.keys(MEMO_PENDING).forEach(function (qid) { MEMO_PENDING[qid](); });
  }

  /* After an import has changed memos under the cards: each box takes the
     stored text, unless the learner is in it or has an edit still pending.
     A card that has no box yet gets one only if a note now exists for it. */
  function syncMemoCard(qid) {
    var art = byId("q-" + qid);
    if (!art) return;
    var tag = art.querySelector(".has-memo");
    if (tag) tag.hidden = !hasMemo(qid);
    var box = art.querySelector(".memo");
    if (!box || !memoReadable) return;
    var ta = box.querySelector(".memo-text");
    if (!ta) {
      if (hasMemo(qid)) openMemo(box, qid, false);
      return;
    }
    if (ta === document.activeElement || MEMO_PENDING[qid]) return;
    ta.value = memoText(qid);
    memoFit(ta);
  }

  /* The one place a note's heading, textarea, count and listeners are made,
     for all three ways a card comes to need them: built with a note, the Add
     a note click, and an import that brings a note. Idempotent. Returns the
     textarea. */
  function openMemo(box, qid, focus) {
    var have = box.querySelector(".memo-text");
    if (have) return have;
    var add = box.querySelector(".memo-add");
    add.hidden = true;

    var head = el("div", "memo-head");
    var h = el("p", "memo-h", "Your note");
    h.id = "memo-h-" + qid;
    var status = el("span", "memo-status");
    status.setAttribute("role", "status");
    head.appendChild(h);
    head.appendChild(status);

    var ta = document.createElement("textarea");
    ta.className = "memo-text";
    ta.maxLength = MEMO_MAX;
    ta.rows = 3;
    ta.setAttribute("aria-labelledby", h.id);
    ta.placeholder = "Only you can see this. Why you got it wrong, a mnemonic, what to reread.";
    ta.value = memoText(qid);
    /* outside the live region, or it would be read out on every keystroke */
    var count = el("span", "memo-count");
    count.hidden = true;

    /* the count is formatted only while it shows, past MEMO_COUNT_AT */
    function paintCount() {
      var n = ta.value.length;
      count.hidden = n <= MEMO_COUNT_AT;
      if (!count.hidden) count.textContent = n.toLocaleString("en-CA") + " / " + MEMO_MAX_TEXT;
    }

    /* The timer holds this card's box and is not cancelled by losing focus.
       A blur normally flushes it, but the edit must also land where the box
       is hidden with the cursor still inside (a reset, or a paper starting,
       sets the answer to display:none), since a blur is not guaranteed there
       in every browser. */
    var timer = null;
    function flush() {
      if (timer) { window.clearTimeout(timer); timer = null; }
      if (!MEMO_PENDING[qid]) return;
      /* Typing and clearing in a box this tab never held a note for is not a
         delete. Writing a tombstone would carry a newer stamp than another
         device's real note and erase it on the next merge. */
      if (!ta.value.trim() && !hasMemo(qid)) {
        delete MEMO_PENDING[qid];
        status.textContent = "";
        return;
      }
      var saved = writeMemo(qid, ta.value);
      status.textContent = saved ? "Saved" : "Not saved: the browser refused storage";
      if (saved) delete MEMO_PENDING[qid];
      paintMemo(qid);
    }

    ta.addEventListener("input", function () {
      /* maxlength stops typing; this catches input that got past it, such as
         some paste and IME paths. Setting .value from code fires no input. */
      if (ta.value.length > MEMO_MAX) ta.value = ta.value.slice(0, MEMO_MAX);
      MEMO_PENDING[qid] = flush;
      status.textContent = "";
      memoFit(ta);
      paintCount();
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(flush, MEMO_DELAY);
    });
    ta.addEventListener("blur", flush);
    ta.addEventListener("focus", function () { memoFit(ta); });

    box.insertBefore(head, add);
    box.insertBefore(ta, add);
    box.insertBefore(count, add);
    paintCount();
    memoFit(ta);
    /* Without field-sizing the box is sized from its scrollHeight, which is 0
       while it is built off-page or inside a hidden answer. Fitting again
       whenever its width changes catches the moment it is first laid out;
       width only, because the fit itself changes the height. */
    if (!FIELD_SIZING && window.ResizeObserver) {
      var seenW = -1;
      new ResizeObserver(function (entries) {
        var w = entries[0].contentRect.width;
        if (w !== seenW) {
          seenW = w;
          /* next frame: fitting here resizes the observed box, which Firefox
             and Safari report as a loop error event */
          window.requestAnimationFrame(function () { memoFit(ta); });
        }
      }).observe(ta);
    }
    if (focus) ta.focus();
    return ta;
  }

  /* The memo sits in the answer, so it shows exactly when the answer does,
     by whichever path revealed it, and a sat paper hides it with the rest.
     A card with no note carries only a quiet button; its box is built when
     the button is pressed or a note arrives, because two thousand empty
     boxes down the stream would be noise and slow the page's first paint. */
  function buildMemo(q) {
    var qid = q.qid;
    var box = el("div", "memo");
    if (!memoReadable) {
      var head = el("div", "memo-head");
      var h = el("p", "memo-h", "Your note");
      h.id = "memo-h-" + qid;
      head.appendChild(h);
      box.appendChild(head);
      box.appendChild(el("p", "memo-off", "Notes cannot be kept in this browser."));
      return box;
    }
    var add = el("button", "btn ghost memo-add", "Add a note");
    add.type = "button";
    box.appendChild(add);
    add.addEventListener("click", function () { openMemo(box, qid, true); });
    if (hasMemo(qid)) openMemo(box, qid, false);
    return box;
  }

  /* A stem that says "select all that apply" is answered as select-all even
     when its key has one letter: a single-pick button gives the answer away
     the moment it is clicked, and the "select N" count would too, so these
     say "select all that apply" instead. tools/key_fixes.py repairs the keys
     themselves; this only decides how the question is asked. */
  var SELECT_ALL_RE = /select all|all that apply|choose all|mark all|more than (one|1) answer/i;
  function markSelectAll(q) {
    var stem = String(q.stem || "").replace(/<[^>]+>/g, " ");
    q.selectAll = SELECT_ALL_RE.test(stem);
    if (q.selectAll && !q.multi && !q.free && !q.unscorable &&
        q.kind !== "pairing" && q.options && q.options.length && q.correct.length) {
      q.multi = true;
    }
  }

  /* tools/key_fixes.py keeps the source's key as sourceKey when it changes one */
  function keyCorrected(q) {
    return Array.isArray(q.sourceKey) &&
      q.sourceKey.slice().sort().join() !== (q.correct || []).slice().sort().join();
  }

  function buildQuestion(q) {
    var art = el("article", "q");
    art.id = "q-" + q.qid;
    art.dataset.qid = q.qid;
    art.dataset.kind = q.kind;

    var head = el("div", "qhead");
    head.appendChild(el("span", "qnum", "Q" + q.num));
    head.appendChild(el("span", "tag", q.sourceLabel));
    if (!q.keyed) head.appendChild(el("span", "tag reasoned", "no answer key"));
    if (KIND_LABEL[q.kind]) head.appendChild(el("span", "tag kind", KIND_LABEL[q.kind]));
    if (q.multi) head.appendChild(el("span", "tag multi",
      q.selectAll ? "select all that apply" : "select " + q.correct.length));
    if (q.retired) head.appendChild(el("span", "tag retired", "retired"));
    /* shown by the stylesheet while the card carries is-due */
    head.appendChild(el("span", "tag due-tag", "due for review"));
    var hasErr = (q.flags || []).some(function (f) {
      return f.type === "bug" || f.type === "red" ||
             (f.type === "warning" && f.title !== "No explanation in the module");
    });
    if (hasErr) head.appendChild(el("span", "tag errflag", "source error flagged"));
    if (keyCorrected(q)) head.appendChild(el("span", "tag fixed", "key corrected"));
    head.appendChild(el("span", "spacer"));

    /* says a memo exists without saying what it is; the memo itself is in
       the answer. CSS hides it once the answer shows and while a paper is
       sat, so paintQuestion never has to know about it. */
    var mtag = el("span", "tag has-memo", "your note");
    mtag.title = "Answer to see your note";
    mtag.hidden = !hasMemo(q.qid);
    /* the tag, the report link and the star wrap as one unit, so the star
       never drops to a header row of its own on a narrow screen. Report sits
       up here rather than in the foot, where it read as a twin of reset. */
    var endcap = el("span", "qhead-end");
    endcap.appendChild(mtag);
    endcap.appendChild(reportButton(q));

    var star = el("button", "star-btn", "★");
    star.type = "button";
    star.title = "Star for review";
    star.setAttribute("aria-label", "Star question " + q.num);
    star.setAttribute("aria-pressed", "false");
    star.addEventListener("click", function () {
      persist(q.qid, { flagged: !isStarred(q.qid) });
    });
    endcap.appendChild(star);
    head.appendChild(endcap);
    art.appendChild(head);

    /* Shown only in a shuffled stream, where the week and lecture headings are
       gone. In bank order the heading three lines up already says this, and
       repeating it on every card is noise. */
    art.appendChild(el("p", "qwhere",
      (TERM ? (BLOCK_NAME[q.block] || q.block) + " \u00b7 " : "") +
      (q.week === null ? "No week" : "Week " + q.week) + " \u00b7 " + q.lecture));

    if (q.preamble) {
      /* a bare-string preamble rendered as "Instructions: undefined" (#65) */
      var preObj = typeof q.preamble === "object" ? q.preamble : { html: q.preamble };
      var pre = el("div", "preamble");
      pre.appendChild(el("span", "pt", preObj.title || "Instructions"));
      var pb = el("div");
      pb.innerHTML = preObj.html;
      pre.appendChild(pb);
      art.appendChild(pre);
    }

    var stem = el("div", "stem");
    stem.innerHTML = q.stem;
    art.appendChild(stem);

    if (q.options.length) {
      var list = el("ul", "opts");
      q.options.forEach(function (o) {
        var li = document.createElement("li");
        var b = el("button", "opt");
        b.type = "button";
        b.dataset.letter = o.letter;
        b.appendChild(el("span", "L", o.letter));
        var t = el("span", "t");
        t.innerHTML = o.html;
        b.appendChild(t);
        b.appendChild(el("span", "verdict"));
        if (q.unscorable) b.disabled = true;
        else b.addEventListener("click", function () { pick(q, art, o.letter); });
        li.appendChild(b);
        if (!q.unscorable) {
          /* right-click is the exam-software habit; the button is for touch */
          b.addEventListener("contextmenu", function (e) {
            if (art.classList.contains("revealed")) return;
            e.preventDefault();
            strike(q.qid, o.letter);
          });
          var x = el("button", "opt-x", "\u2715");
          x.type = "button";
          x.title = "Cross out (or right-click the option)";
          x.setAttribute("aria-label", "Cross out option " + o.letter);
          x.setAttribute("aria-pressed", "false");
          x.addEventListener("click", function () { strike(q.qid, o.letter); });
          li.insertBefore(x, b);
        }
        list.appendChild(li);
      });
      art.appendChild(list);
    }

    if (q.kind === "pairing" && q.pairs && q.pairs.items) {
      art.appendChild(buildPairing(q, art));
    }

    if (q.unscorable) {
      var bn = el("div", "banner pre");
      bn.appendChild(el("b", null, "Not scored"));
      bn.appendChild(document.createTextNode(
        "The source gives no defensible answer for this one, so it is left out of the accuracy figures. Read why, then move on."));
      art.appendChild(bn);
      var a1 = el("div", "actions");
      var sh = el("button", "btn ghost", "Show the problem");
      sh.type = "button";
      sh.addEventListener("click", function () { art.classList.add("revealed"); });
      a1.appendChild(sh);
      art.appendChild(a1);
    } else if (q.kind === "pairing" && q.pairs && q.pairs.items) {
      var a4 = el("div", "actions");
      var pc = el("button", "btn", "Check answer");
      pc.type = "button";
      pc.dataset.role = "check";
      pc.disabled = true;
      pc.addEventListener("click", function () { submitPairing(q, art); });
      a4.appendChild(pc);
      a4.appendChild(el("span", "hint", "fill every row, then check"));
      art.appendChild(a4);
    } else if (q.free) {
      var a2 = el("div", "actions");
      var show = el("button", "btn", "Show answer");
      show.type = "button";
      show.addEventListener("click", function () { art.classList.add("revealed"); });
      var got = el("button", "btn ghost", "I had it");
      got.type = "button";
      got.addEventListener("click", function () {
        art.classList.add("revealed");
        persist(q.qid, {
          status: "correct",
          attempt: { ts: Date.now(), chosen: "self", correct: true }
        });
      });
      var mis = el("button", "btn ghost", "I missed it");
      mis.type = "button";
      mis.addEventListener("click", function () {
        art.classList.add("revealed");
        persist(q.qid, {
          status: "wrong",
          attempt: { ts: Date.now(), chosen: "self", correct: false }
        });
      });
      a2.appendChild(show);
      a2.appendChild(got);
      a2.appendChild(mis);
      art.appendChild(a2);
    } else if (q.multi) {
      var a3 = el("div", "actions");
      var check = el("button", "btn", "Check answer");
      check.type = "button";
      check.dataset.role = "check";
      check.disabled = true;
      check.addEventListener("click", function () { submitMulti(q, art); });
      a3.appendChild(check);
      a3.appendChild(el("span", "hint", q.selectAll
        ? "select all that apply, then check"
        : "select " + q.correct.length + ", then check"));
      art.appendChild(a3);
    }

    var ans = el("div", "answer");
    if (!q.keyed) {
      var nk = el("div", "banner");
      nk.appendChild(el("b", null, "No answer key"));
      nk.appendChild(document.createTextNode(
        "Reasoned from the lecture content, not transcribed from a key. Verify before relying on it."));
      ans.appendChild(nk);
    }
    ans.appendChild(el("p", "ans-h", q.keyed ? (q.answerTitle || "Answer") : "Reasoned answer"));
    var ab = el("div", "ans-body");
    ab.innerHTML = q.answer;
    linkTerms(ab, q);
    ans.appendChild(ab);
    (q.flags || []).forEach(function (f) {
      var c = el("div", "callout k-" + (/^[a-z]+$/.test(f.type) ? f.type : "note"));
      c.appendChild(el("span", "ct", f.title || "Note"));
      var cb = el("div");
      cb.innerHTML = f.html;
      c.appendChild(cb);
      ans.appendChild(c);
    });

    /* The lecture to go back to, at the FOOT of the explanation rather than the
       head of the card. It is the next thing wanted after reading why an answer
       was wrong, and before answering it is a hint. */
    var src = el("p", "ans-src");
    src.appendChild(el("span", "sl", "Review"));
    src.appendChild(buildWhere(q));
    ans.appendChild(src);
    ans.appendChild(buildMemo(q));

    art.appendChild(ans);

    var foot = el("div", "qfoot");
    foot.appendChild(el("span", "qid", q.qid));
    foot.appendChild(el("span", "qid attempts"));
    var rst = el("button", "reset-q", "reset");
    rst.type = "button";
    rst.hidden = true;
    rst.addEventListener("click", function () { forget(q.qid); });
    foot.appendChild(rst);
    art.appendChild(foot);
    return art;
  }

  function pick(q, art, letter) {
    /* While a block is being sat, a pick is held in memory rather than
       written through: nothing reaches localStorage until submit. */
    if (staging()) {
      var cur = testChosen(q.qid);
      if (q.multi) {
        var at = cur.indexOf(letter);
        if (at === -1) cur = cur.concat([letter]);
        else cur = cur.slice(0, at).concat(cur.slice(at + 1));
      } else {
        cur = (cur.length === 1 && cur[0] === letter) ? [] : [letter];
      }
      TEST.picks[q.qid] = cur;
      paintQuestion(q.qid);
      paintTest();
      return;
    }
    if (q.multi) {
      if (art.classList.contains("revealed")) return;
      var btn = art.querySelector('.opt[data-letter="' + letter + '"]');
      btn.dataset.pick = btn.dataset.pick === "on" ? "" : "on";
      art.querySelector('[data-role="check"]').disabled =
        art.querySelectorAll('.opt[data-pick="on"]').length === 0;
      return;
    }
    var correct = q.correct.indexOf(letter) !== -1;
    persist(q.qid, {
      status: correct ? "correct" : "wrong",
      attempt: { ts: Date.now(), chosen: letter, correct: correct }
    });
  }

  function submitMulti(q, art) {
    if (staging()) return;
    var picked = [].slice.call(art.querySelectorAll('.opt[data-pick="on"]'))
      .map(function (b) { return b.dataset.letter; })
      .sort();
    var correct = picked.join("+") === q.correct.slice().sort().join("+");
    persist(q.qid, {
      status: correct ? "correct" : "wrong",
      attempt: { ts: Date.now(), chosen: picked.join("+"), correct: correct }
    });
  }

  function paintPairing(art, q, qid, reveal) {
    var picks = staging() ? (TEST.picks[qid] || null) : pairStored(qid);
    var key = pairKey(q);
    [].forEach.call(art.querySelectorAll("select.ps"), function (sel) {
      var i = parseInt(sel.dataset.i, 10);
      var v = (picks && picks[i] !== undefined) ? picks[i] : -1;
      sel.value = v === -1 ? "" : String(v);
      sel.disabled = reveal;
      var row = sel.parentNode.parentNode, mark = row.querySelector(".pmark");
      mark.textContent = "";
      row.dataset.mark = "";
      if (!reveal) return;
      if (v === key[i]) { row.dataset.mark = "hit"; mark.textContent = "correct"; }
      else {
        row.dataset.mark = "miss";
        mark.textContent = (v === -1 ? "left blank \u00b7 " : "\u2192 ") + q.pairs.items[i].right;
      }
    });
    var chk = art.querySelector('[data-role="check"]');
    if (chk && !reveal) chk.disabled = pairReadRows(art).indexOf(-1) !== -1;
  }

  function paintQuestion(qid) {
    var art = byId("q-" + qid);
    if (!art) return;
    var q = QMAP[qid], st = stateOf(qid), done = st !== "unseen";

    /* A staged block answers from TEST.picks, not from the store, and reveals
       nothing: no verdict, no state stripe, options still live so the answer
       can be changed right up to the submit. */
    var chosen, reveal;
    if (staging()) {
      chosen = testChosen(qid);
      done = chosen.length > 0;
      reveal = false;
    } else if (isDue(qid)) {
      /* back in the queue: asked again as if new, with no trace of the last
         pick, and marked so you know why a question you did is open again */
      chosen = [];
      reveal = false;
    } else {
      chosen = chosenOf(qid) || [];
      reveal = done && revealOk();
    }
    art.classList.toggle("is-due", !staging() && isDue(qid));

    art.dataset.state = reveal ? st : "unseen";
    if (!q.unscorable) art.classList.toggle("revealed", reveal);
    art.querySelector(".star-btn").setAttribute("aria-pressed", isStarred(qid) ? "true" : "false");

    [].forEach.call(art.querySelectorAll(".opt"), function (b) {
      if (q.unscorable) return;
      var L = b.dataset.letter;
      b.disabled = reveal;
      b.dataset.pick = (!reveal && chosen.indexOf(L) !== -1) ? "on" : "";
      /* the line stays after the reveal, so a crossed-out key shows itself */
      var struck = isStruck(qid, L);
      b.dataset.struck = struck ? "on" : "";
      var x = b.parentNode.querySelector(".opt-x");
      if (x) {
        x.setAttribute("aria-pressed", struck ? "true" : "false");
        x.hidden = reveal;
      }
      var v = b.querySelector(".verdict");
      v.textContent = "";
      b.dataset.mark = "";
      if (!reveal) return;
      var isKey = q.correct.indexOf(L) !== -1, wasPicked = chosen.indexOf(L) !== -1;
      if (wasPicked && isKey) { b.dataset.mark = "hit"; v.textContent = "your pick · correct"; }
      else if (wasPicked) { b.dataset.mark = "miss"; v.textContent = "your pick"; }
      else if (isKey) { b.dataset.mark = "key"; v.textContent = "correct"; }
    });

    if (q.kind === "pairing" && q.pairs && q.pairs.items) paintPairing(art, q, qid, reveal);

    /* nothing to "check" while staging - the pick IS the answer until submit */
    var check = art.querySelector('[data-role="check"]');
    if (check) check.hidden = reveal || staging();

    var atts = attemptsOf(qid);
    art.querySelector(".attempts").textContent = atts.length > 1 ? atts.length + " attempts" : "";
    art.querySelector(".reset-q").hidden = staging() || (!reveal && !isStarred(qid));
  }

  /* ---------- filters ---------- */

  /* One predicate per filter group rather than one combined test: a facet's
     own count has to honour the other two groups and ignore itself, which is
     what makes "Week 3" read as "3 of the questions you are looking at". */
  /* Within a group the picks are an OR - week 1 or week 2 - and the four
     groups are ANDed together. That is the only reading that makes a second
     pick widen the stream rather than empty it. */
  /* The block a question came from. On a block page every question shares
     one, so the group is hidden and this is always true; on the term page it
     is the first cut most people want. */
  function blockOk(q) { return !filters.block.length || isOn("block", q.block); }

  function famOk(q) { return !filters.family.length || isOn("family", q.family); }

  function weekOk(q) { return !filters.week.length || isOn("week", weekKey(q)); }

  /* Tags cut across the other three: the anatomy strand is taught in one block
     but its questions arrive as modules and as workbook chapters, so neither
     the family row nor the week chip can gather them. A question carries none
     unless it was tagged, and most carry none. */
  function tagsOf(q) { return Array.isArray(q.tags) ? q.tags : []; }

  /* ---------- which lecture a question tests ---------- */

  /* The weak-spot panel counts by lecture, and the lecture a question tests is
     the one review_lectures.py resolved it to, not the one it was filed under:
     the filed names differ between sets ("Concept Checks - ..." beside
     "01 - Intro to Diabetes") and would split one lecture into several. Where
     nothing resolved, the filed lecture and its week are all there is, so
     that pair is the key. A question that tests two lectures counts under
     both, the same way a question with two tags counts under each. */
  var LECTURE_NAME = Object.create(null);
  var LECTURE_WEEK = Object.create(null);
  var LECKEYS = Object.create(null);

  function lectureKeysOf(q) {
    var hit = LECKEYS[q.qid];
    if (hit) return hit;
    var keys = [];
    (q.review || []).forEach(function (r) {
      if (!r || r.w === undefined || r.w === null || !r.t) return;
      var k = "w" + r.w + ":" + (r.n || r.t);
      if (keys.indexOf(k) !== -1) return;
      keys.push(k);
      if (!LECTURE_NAME[k]) {
        LECTURE_NAME[k] = (r.n ? r.n + " - " : "") + r.t;
        LECTURE_WEEK[k] = String(r.w);
      }
    });
    if (!keys.length && q.lecture) {
      var k = "f" + weekKey(q) + ":" + q.lecture;
      keys.push(k);
      if (!LECTURE_NAME[k]) {
        LECTURE_NAME[k] = q.lecture;
        LECTURE_WEEK[k] = weekKey(q);
      }
    }
    LECKEYS[q.qid] = keys;
    return keys;
  }

  function lectureOk(q) {
    return !filters.lecture.length ||
      lectureKeysOf(q).some(function (k) { return filters.lecture.indexOf(k) !== -1; });
  }

  function tagOk(q) {
    if (!filters.tag.length) return true;
    var t = tagsOf(q);
    return filters.tag.some(function (k) { return t.indexOf(k) !== -1; });
  }

  /* Starred and Your note are not states the other three can be in - a
     starred or noted question is also unseen or wrong or correct - so picking
     Wrong and Starred asks for the union of two overlapping sets, not for
     their intersection. */
  function statusIs(q, k) {
    var st = stateOf(q.qid);
    switch (k) {
      case "unseen":  return st === "unseen";
      case "wrong":   return st === "wrong";
      case "correct": return st === "correct";
      case "starred": return isStarred(q.qid);
      case "noted":   return hasMemo(q.qid);
      case "due":     return !!DUE_SEEN[q.qid] || isDue(q.qid);
      default:        return true;
    }
  }

  function statusOk(q) {
    if (!filters.status.length) return true;
    return filters.status.some(function (k) { return statusIs(q, k); });
  }

  /* ---------- search ---------- */

  /* markup to words: block-level tags end a word and inline ones do not, so
     two paragraphs stay two words and a bolded half of one word stays one */
  function plainText(html) {
    return (html || "")
      .replace(/<\/?(?:p|div|li|ol|ul|br|tr|td|th|h[1-6]|blockquote|table)\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, "\"")
      .replace(/&#39;/g, "'");
  }

  /* The sixth facet. Its value is a typed query, and every word of it has to
     appear somewhere in the question - preamble, stem, options, review line -
     in any order: a stem is a long clinical vignette, and "warfarin bleeding"
     is the question people mean even when the two words sit a sentence apart.
     The notes tab searches by the same rule. The rule and the highlighter
     live in portal.js, on window.PORTAL_SEARCH, and this file keeps only what
     is the bank's own: which text a question is searched by, and where the
     marks may go.

     The answer and its explanation are never read. A search for "metformin"
     that surfaced every question whose ANSWER is metformin would hand out the
     key before the question was attempted.

     A memo is read too (searchOk adds it), and that is no exception to the
     rule: the rule keeps the bank's own key out of the search, and a memo is
     the learner's own words. If they wrote the answer into it, that was
     their choice. */
  function searchText(q) {
    var parts = [q.stem];
    /* a preamble is {title, html}; render() also accepts a bare string */
    if (q.preamble && typeof q.preamble === "object") parts.push(q.preamble.title, q.preamble.html);
    else parts.push(q.preamble);
    (q.options || []).forEach(function (o) { parts.push(o.html); });
    /* a pairing's choices are its options, they just live in pairs.items */
    if (q.pairs && q.pairs.items) {
      q.pairs.items.forEach(function (it) { parts.push(it.left, it.right); });
    }
    /* the review line as the reader sees it: the week, the lecture the set
       named, and any lecture review_lectures.py resolved the question to */
    parts.push(q.weekLabel, q.lecture);
    (q.review || []).forEach(function (r) { parts.push(r.t); });
    return plainText(parts.join(" ")).toLowerCase();
  }

  /* Looked up when called rather than at load, because portal.js is the
     later script tag on the page. */
  function search() { return window.PORTAL_SEARCH; }

  function searchWords(query) {
    return search() ? search().words(query) : [];
  }

  function searchHit(hay, words) {
    return search() ? search().hit(hay, words) : true;
  }

  /* The pure form: one question, one query, no state. It is what the test
     script exercises; the memo is handed in rather than looked up. */
  function searchMatches(q, query, memo) {
    var hay = searchText(q);
    if (memo) hay += " " + String(memo).toLowerCase();
    return searchHit(hay, searchWords(query));
  }

  /* The haystack is stripped once per question rather than on every keystroke
     - the facet counts and the stream each ask about every question per pass */
  var SEARCH_HAY = Object.create(null);

  /* the word list is split once per query, not once per question per pass */
  var SEARCH_WORDS = { query: null, words: [] };

  function currentWords() {
    if (SEARCH_WORDS.query !== filters.search) {
      SEARCH_WORDS = { query: filters.search, words: searchWords(filters.search) };
    }
    return SEARCH_WORDS.words;
  }

  function searchOn() { return currentWords().length > 0; }

  function searchOk(q) {
    var words = currentWords();
    if (!words.length) return true;
    var hay = SEARCH_HAY[q.qid];
    if (hay === undefined) hay = SEARCH_HAY[q.qid] = searchText(q);
    /* the memo is appended per check rather than cached, so an edit needs
       no invalidation; only noted questions pay for it */
    var memo = memoText(q.qid);
    if (memo) hay = hay + " " + memo.toLowerCase();
    return searchHit(hay, words);
  }

  function setSearch(v) {
    var next = v || "";
    if (next === filters.search) return;
    filters.search = next;
    syncSearchBox();
    afterFilterChange();
  }

  /* the box, the chip and the Clear-all button can each change the query, so
     the input is made to agree with the facet rather than the other way round */
  function syncSearchBox() {
    var box = byId("bank-q"), clear = byId("bank-q-clear");
    if (box && box.value !== filters.search) box.value = filters.search;
    if (clear) clear.hidden = !searchOn();
  }

  /* ---------- search highlights ---------- */

  /* portal.js's walker paints the marks, by its painting rule: the floor a
     word must reach to be painted and the budget one pass stops at are its.
     Marks go into the parts of the question the search read - preamble,
     stem, options - and never into the answer, which it did not. */
  var SEARCH_MARKED = [];

  /* A memo is in a textarea, where a mark cannot go, and before the answer
     shows it is hidden. So a memo that matched lights its tag and its
     heading instead, and the learner can see why the card is in play. These
     cost nothing like a text mark does and do not spend the budget. */
  var MEMO_MARKED = [];

  function unmarkSearch() {
    if (search()) search().unmark(SEARCH_MARKED);
    SEARCH_MARKED = [];
    MEMO_MARKED.forEach(function (n) { n.classList.remove("memo-hit"); });
    MEMO_MARKED = [];
  }

  function memoHit(qid, words) {
    var m = memoText(qid).toLowerCase();
    return !!m && words.some(function (w) { return m.indexOf(w) !== -1; });
  }

  function paintSearchMarks(live) {
    var s = search();
    unmarkSearch();
    if (!s) return;
    var words = s.paintWords(currentWords());
    if (!words.length) return;
    var budget = s.MARK_BUDGET;
    QUESTIONS.forEach(function (q) {
      if (!live[q.qid]) return;
      var art = byId("q-" + q.qid);
      if (!art) return;
      if (memoHit(q.qid, words)) {
        [].forEach.call(art.querySelectorAll(".has-memo, .memo-h"), function (n) {
          n.classList.add("memo-hit");
          MEMO_MARKED.push(n);
        });
      }
      if (budget <= 0) return;
      var made = 0;
      [].forEach.call(art.querySelectorAll(".preamble, .stem, .opts .t"), function (part) {
        made += s.mark(part, words, budget - made);
      });
      if (made) { SEARCH_MARKED.push(art); budget -= made; }
    });
  }

  function matches(qid) {
    var q = QMAP[qid];
    return blockOk(q) && famOk(q) && weekOk(q) && tagOk(q) && statusOk(q) &&
           searchOk(q) && lectureOk(q);
  }

  // qids currently passing the filters that actually have something to clear
  function shownWithProgress() {
    return QUESTIONS.filter(function (q) { return progress[q.qid] && matches(q.qid); })
                    .map(function (q) { return q.qid; });
  }

  /* The qids in play, in bank order. In a sat block that is the block; in a
     tutor stream it is whatever the filters match. Bank order either way -
     the draw decides WHICH questions, never what order you meet them in, so
     a block still reads week by week. */
  function inPlayIds() {
    if (MODE === "test" && TEST.ids) {
      var set = Object.create(null);
      TEST.ids.forEach(function (id) { set[id] = 1; });
      return inDeckOrder(QUESTIONS.filter(function (q) { return set[q.qid]; })
                                  .map(function (q) { return q.qid; }));
    }
    return inDeckOrder(QUESTIONS.filter(function (q) { return matches(q.qid); })
                                .map(function (q) { return q.qid; }));
  }

  /* Paging is the filter trick with a narrower predicate: the stream already
     builds every question once and hides what is out of play, so one at a
     time is "hide all but one" and every other part of the engine - progress,
     stars, the keyboard steps, the resume point - carries over untouched. */
  function applyFilters() {
    applyStreamOrder();            // a no-op unless the search or order changed
    var ids = inPlayIds(), live = Object.create(null);
    if (VIEW === "paged" && ids.length) {
      if (pageIdx >= ids.length) pageIdx = ids.length - 1;
      if (pageIdx < 0) pageIdx = 0;
      live[ids[pageIdx]] = 1;
    } else {
      ids.forEach(function (id) { live[id] = 1; });
    }

    var shown = 0;
    QUESTIONS.forEach(function (q) {
      var art = byId("q-" + q.qid);
      /* buildStream only renders questions whose family is declared on the
         block, so a bank carrying a family portal.py does not list yet has
         no node here. Before this guard that was a null dereference that
         took the whole questions tab down - one stray family, blank page. */
      if (!art) return;
      var ok = !!live[q.qid];
      art.hidden = !ok;
      if (ok) shown++;
    });
    // a heading survives only while a question under it is still visible
    [].forEach.call(document.querySelectorAll(".lecbar"), function (h) {
      var any = false, n = h.nextElementSibling;
      while (n && n.classList.contains("q")) {
        if (!n.hidden) { any = true; break; }
        n = n.nextElementSibling;
      }
      h.hidden = !any;
    });
    [].forEach.call(document.querySelectorAll(".weekbar"), function (h) {
      var any = false, n = h.nextElementSibling;
      while (n && !n.classList.contains("weekbar")) {
        if (n.classList.contains("q") && !n.hidden) { any = true; break; }
        n = n.nextElementSibling;
      }
      h.hidden = !any;
    });

    var narrowed = filters.status.length > 0 || filters.week.length > 0 ||
                   filters.tag.length > 0 || filters.block.length > 0 || searchOn() ||
                   filters.lecture.length > 0;
    [].forEach.call(document.querySelectorAll(".family"), function (f) {
      if (filters.family.length && !isOn("family", f.dataset.family)) { f.hidden = true; return; }
      /* a coverage gap is worth showing where the stream is grouped by set,
         and means nothing in a shuffled list that is not grouped at all */
      if (f.dataset.count === "0") { f.hidden = shuffling() || !!narrowed; return; }
      f.hidden = !f.querySelector(".q:not([hidden])");
    });
    [].forEach.call(document.querySelectorAll(".fam-gap"), function (g) {
      g.hidden = shuffling() || !!narrowed;
    });
    /* after the sets, because it asks which of them are left standing */
    [].forEach.call(document.querySelectorAll(".blockgroup"), function (g) {
      g.hidden = !g.querySelector(".family:not([hidden])");
    });
    paintSearchMarks(live);
    /* the empty state belongs to the filters, not to the page you are on */
    byId("empty").hidden = ids.length > 0;
    indexVisible();
    paintPos();
    paintBar();
    paintTest();
    paintPagebar(ids);
  }

  /* Changing a filter while a block is being sat draws a new block. The
     alternative - quietly editing the block under you - would make the score
     mean nothing. */
  function afterFilterChange() {
    pageIdx = 0;
    if (MODE === "test") { redrawBlock(); return; }
    applyFilters();
  }

  function setFacet(name, keys) {
    filters[name] = keys;
    if (name === "block") writeHash();
    afterFilterChange();
  }

  /* ---------- the block in the address bar ---------- */

  /* A block page used to BE the link to a block's questions. Now the block is
     one value of one filter, so the filter has to be linkable or that address
     is lost - it is what every block page's third tab points at, and what
     someone sends when they say "these are the ones to do".

     Only the block, and only on the pooled page: the other four facets are
     things you try and drop within a session, where the block is where you
     started. replaceState rather than the hash, so dragging the filter does
     not fill the Back button with every combination passed through.

     The lecture rides along too, because the button at the end of a note
     sends you here for that note's lectures, and "the questions for lecture
     02" is as worth bookmarking or sending as a block. The address writes it
     w1-02 for the key lectureKeysOf makes as w1:02, a colon being a poor
     thing to put in a link; a lecture taught in parts is w7-02.1. Only
     numbered lectures have that form; a weak
     spot keyed by a filed name stays a chip and out of the address. */
  function readHash() {
    if (!TERM) return;
    var h = window.location.hash || "";
    var m = /(?:^|[#&])block=([a-z0-9_,-]+)/i.exec(h);
    if (m) {
      var want = m[1].split(",").filter(function (k) {
        return BLOCK_NAME[k] !== undefined;
      });
      if (want.length) filters.block = want;
    }
    /* one question, from the landing page's search of the whole portal: the
       block comes along in the same address, and start() lands on it */
    var q = /(?:^|[#&])q=([A-Za-z0-9_.:-]+)/.exec(h);
    LINKED = q ? q[1] : null;
    var l = /(?:^|[#&])lecture=([w0-9.,-]+)/i.exec(h);
    if (l) {
      filters.lecture = l[1].split(",").filter(function (k) {
        return /^w\d+-\d+(\.\d+)?$/i.test(k);
      }).map(function (k) { return k.replace("-", ":"); });
    }
  }

  var LINKED = null;                 // the question a link asked for

  /* Called once the stream is built. A question the filters hide (a status
     filter kept from last time) is let through by clearing them; one the
     bank no longer has leaves the page as it was. */
  function landOnLinked() {
    var qid = LINKED;
    LINKED = null;
    if (!qid || !QMAP[qid]) return;
    if (!matches(qid)) {
      var blocks = filters.block;
      clearFilters();
      filters.block = blocks;
      applyFilters();
    }
    if (VIEW === "paged") {
      pageIdx = Math.max(0, inPlayIds().indexOf(qid));
      applyFilters();
    }
    ANCHOR = qid; RESUMING = false;
    var art = byId("q-" + qid);
    if (!art) return;
    art.classList.add("is-linked");
    CURRENT = qid;
    /* The stream is still growing under the jump (pictures and diagrams
       arriving above the question push it down), so one scroll lands short.
       It jumps rather than glides, and re-aims until the question holds
       still, for a few seconds at most; the reader scrolling or pressing a
       key ends it at once. */
    var tries = 0, stop = false;
    function quit() { stop = true; }
    ["wheel", "touchstart", "keydown", "mousedown"].forEach(function (ev) {
      window.addEventListener(ev, quit, { once: true, passive: true });
    });
    (function aim() {
      if (stop) return;
      var top = art.getBoundingClientRect().top;
      if (Math.abs(top - 16) > 2) window.scrollTo(0, top + window.pageYOffset - 16);
      if (++tries < 16) window.setTimeout(aim, 250);
      else paintPos();
    })();
  }

  function writeHash() {
    if (!TERM || !window.history || !window.history.replaceState) return;
    var lecs = filters.lecture.filter(function (k) { return /^w\d+:\d+(\.\d+)?$/.test(k); })
      .map(function (k) { return k.replace(":", "-"); });
    var parts = [];
    if (filters.block.length) parts.push("block=" + filters.block.join(","));
    if (lecs.length) parts.push("lecture=" + lecs.join(","));
    var h = parts.length ? "#" + parts.join("&") : "";
    try {
      window.history.replaceState(null, "",
        window.location.pathname + window.location.search + h);
    } catch (e) { /* a file:// page refuses this; the filter still works */ }
  }

  function clearFilters() {
    filters.block = [];
    filters.family = [];
    filters.week = [];
    filters.tag = [];
    filters.status = [];
    filters.search = "";
    filters.lecture = [];
    syncSearchBox();
  }

  /* ---------- order ---------- */

  /* Fisher-Yates, in place. Sorting on Math.random() is the usual shortcut and
     it is not a uniform shuffle; with 611 questions that shows. */
  function shuffleInto(list) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = list[i];
      list[i] = list[j]; list[j] = t;
    }
    return list;
  }

  /* One deck for the whole bank, not one per filter. Drawing a fresh order
     every time the filters move would reshuffle the questions under someone
     who only wanted to drop a week, and in one-at-a-time that means losing
     your place. The deck changes when you ask it to and at no other time. */
  function reshuffle() {
    var deck = shuffleInto(QUESTIONS.map(function (q) { return q.qid; }));
    SHUFFLE = Object.create(null);
    deck.forEach(function (qid, i) { SHUFFLE[qid] = i; });
  }

  /* A search ranks the stream best match first, the way the notes tab does:
     two common words still leave dozens of questions that hold both, and the
     ones about them belong on top. The score is portal.js's, with the lecture
     the question came from as its title. A shuffle the learner asked for wins
     over the ranking, and a sat block keeps the order it was drawn in. */
  var RANK = { query: null, score: null };

  function ranking() {
    return !shuffling() && MODE !== "test" && searchOn() &&
           !!(search() && search().score);
  }

  function rankScores() {
    if (RANK.query === filters.search && RANK.score) return RANK.score;
    var s = search(), words = currentWords(), score = Object.create(null);
    QUESTIONS.forEach(function (q) {
      if (!searchOk(q)) return;
      var hay = SEARCH_HAY[q.qid];
      if (hay === undefined) hay = SEARCH_HAY[q.qid] = searchText(q);
      var memo = memoText(q.qid);
      if (memo) hay = hay + " " + memo.toLowerCase();
      score[q.qid] = s.score(hay, String(q.lecture || "").toLowerCase(), words);
    });
    RANK = { query: filters.search, score: score };
    return score;
  }

  /* bank order breaks ties, so equal scores still read week by week */
  var BANK_AT = null;
  function bankAt() {
    if (!BANK_AT) {
      BANK_AT = Object.create(null);
      QUESTIONS.forEach(function (q, i) { BANK_AT[q.qid] = i; });
    }
    return BANK_AT;
  }

  function byRank(a, b) {
    var sc = rankScores(), at = bankAt();
    return ((sc[b] || 0) - (sc[a] || 0)) || (at[a] - at[b]);
  }

  function inDeckOrder(ids) {
    if (shuffling()) {
      return ids.slice().sort(function (a, b) { return SHUFFLE[a] - SHUFFLE[b]; });
    }
    if (ranking()) return ids.slice().sort(byRank);
    return ids;
  }

  /* One at a time needs nothing here - it shows whichever card inPlayIds hands
     it. The continuous stream does: its cards are built inside their family,
     week and lecture headings, so a shuffled stream cannot be made by hiding
     things, the cards have to move. They move into one flat container and come
     back by re-appending each section's children in the order they were built,
     which is exact and cheaper than rebuilding 611 cards. */
  function applyStreamOrder(force) {
    var flat = byId("shuffled");
    if (!flat) return;                 /* a page cached from before this shipped */
    /* the flat list is in use for a shuffle or for a ranking, and a ranking
       is redone whenever the query changes */
    var want = shuffling() ? "shuffle" : ranking() ? "rank:" + filters.search : "";
    var on = flat.dataset.on || "";
    if (want === on && !force) return;

    if (want) {
      var frag = document.createDocumentFragment();
      var ids = QUESTIONS.map(function (q) { return q.qid; });
      ids = shuffling()
        ? ids.sort(function (a, b) { return SHUFFLE[a] - SHUFFLE[b]; })
        : ids.sort(byRank);
      ids.forEach(function (qid) {
        var art = byId("q-" + qid);
        if (art) frag.appendChild(art);
      });
      flat.appendChild(frag);
      flat.hidden = false;
      flat.dataset.on = want;
    } else if (on) {
      HOME.forEach(function (h) {
        h.kids.forEach(function (n) { h.sec.appendChild(n); });
      });
      flat.hidden = true;
      flat.dataset.on = "";
    }
    /* "shuffle" is the styling hook for any flat list: each card says where it
       came from, since the headings that said so are no longer above it */
    if (byId("stream")) byId("stream").dataset.order = want ? "shuffle" : "bank";
  }

  /* Picking Shuffled while already shuffled deals again - the segment is the
     only place to ask for a new order, and wanting another one is the whole
     reason to press it twice. */
  function setOrder(o) {
    if (o !== "bank" && o !== "shuffle") return;
    if (o === ORDER && o === "bank") return;
    ORDER = o;
    if (o === "shuffle") reshuffle();
    applyStreamOrder(true);
    pageIdx = 0;
    syncSegs();
    /* not afterFilterChange: the order a sat block is presented in is not a
       different block, so changing it must not redraw one */
    applyFilters();
    toTop();
  }

  /* ---------- view + mode ---------- */

  function syncSegs() {
    [].forEach.call(document.querySelectorAll("#view-seg button"), function (b) {
      b.setAttribute("aria-pressed", b.dataset.view === VIEW ? "true" : "false");
    });
    [].forEach.call(document.querySelectorAll("#order-seg button"), function (b) {
      b.setAttribute("aria-pressed", b.dataset.order === ORDER ? "true" : "false");
    });
    [].forEach.call(document.querySelectorAll("#mode-seg button"), function (b) {
      b.setAttribute("aria-pressed", b.dataset.mode === MODE ? "true" : "false");
    });
  }

  function setView(v) {
    if ((v !== "stream" && v !== "paged") || VIEW === v) return;
    VIEW = v;
    if (v === "paged") {
      /* land on the question you were already looking at rather than the top
         of the bank - the anchor is what the resume point is built on */
      var ids = inPlayIds(), at = ANCHOR ? ids.indexOf(ANCHOR) : -1;
      pageIdx = at === -1 ? 0 : at;
    }
    syncSegs();
    applyFilters();
    if (v === "paged") toTop();
  }

  function setMode(m) {
    if ((m !== "tutor" && m !== "test") || MODE === m) return;
    MODE = m;
    if (m === "test") {
      drawTest();
    } else {
      TEST.ids = null;
      TEST.picks = Object.create(null);
      TEST.submitted = false;
      TEST.deadline = null;
      stopTick();
      pageIdx = 0;
    }
    syncSegs();
    applyFilters();
    /* reveal is a global condition, so every card has to be repainted */
    QUESTIONS.forEach(function (q) { paintQuestion(q.qid); });
    toTop();
  }

  /* ---------- the sat block ---------- */

  function drawTest() {
    var pool = QUESTIONS.filter(function (q) {
      return matches(q.qid) && gradable(q);
    }).map(function (q) { return q.qid; });

    /* Drawn in bank order, a block would be the same block every time, and the
       first twenty questions of week 1 are not a rehearsal. This picks WHICH
       questions; the Order segment decides what order they arrive in. */
    shuffleInto(pool);
    TEST.poolN = pool.length;
    TEST.asked = TEST.size;
    TEST.ids = pool.slice(0, Math.min(TEST.size, pool.length));
    TEST.picks = Object.create(null);
    TEST.submitted = false;
    TEST.deadline = TEST.limit ? Date.now() + TEST.limit * 60000 : null;
    pageIdx = 0;
  }

  function submitTest() {
    if (!TEST.ids || TEST.submitted) return;
    /* flipped before the writes so persist() paints a revealed card, not a
       staged one */
    TEST.submitted = true;
    TEST.deadline = null;
    stopTick();
    TEST.ids.forEach(function (qid) {
      var q = QMAP[qid], picked = testChosen(qid);
      if (!picked.length) return;         /* left blank stays left blank */
      var correct, chosen;
      if (q.kind === "pairing") {
        correct = pairIsRight(q, picked);
        chosen = picked.join("|");
      } else {
        correct = picked.slice().sort().join("+") === q.correct.slice().sort().join("+");
        chosen = picked.join("+");
      }
      persist(qid, {
        status: correct ? "correct" : "wrong",
        /* tagged, so "what is my accuracy when nothing tells me I am right"
           stays an answerable question later */
        attempt: { ts: Date.now(), chosen: chosen, correct: correct, mode: "test" }
      });
    });
    pageIdx = 0;
    applyFilters();
    TEST.ids.forEach(paintQuestion);
    toTop();
  }

  /* Repaint only the cards that changed hands. This runs on every keystroke
     in the block-size field, and a blanket repaint of a 581-question bank
     there is a visible stutter for no gain. */
  function redrawBlock() {
    var before = TEST.ids || [];
    drawTest();
    applyFilters();
    var touched = Object.create(null);
    before.concat(TEST.ids || []).forEach(function (id) { touched[id] = 1; });
    Object.keys(touched).forEach(paintQuestion);
  }

  function clearResult() {
    var r = byId("tb-result");
    if (r && r.parentNode) r.parentNode.removeChild(r);
  }

  /* The one number a sat block exists to produce, and the grouping that a
     tutor stream structurally cannot show you: which SOURCE you are losing
     marks to, visible only because forty were marked at once. */
  function paintResult() {
    clearResult();
    if (MODE !== "test" || !TEST.submitted || !TEST.ids) return;
    var n = TEST.ids.length, right = 0, blank = 0, missed = [];
    TEST.ids.forEach(function (qid) {
      if (!testChosen(qid).length) { blank++; return; }
      if (stateOf(qid) === "correct") right++; else missed.push(QMAP[qid]);
    });

    var box = el("div", "tb-result");
    box.id = "tb-result";
    box.appendChild(el("h3", null, "Block submitted"));
    box.appendChild(el("div", "big", right + " / " + n));
    box.appendChild(el("p", null,
      (n ? Math.round(right / n * 100) : 0) + "% on this block" +
      (blank ? " \u00b7 " + blank + " left blank" : "") + "."));

    /* The grouping a tutor stream structurally cannot show you, and on a
       pooled paper the block is the cut that changes what you revise next -
       "eleven of your fourteen misses were neurology" is the whole reason to
       sit one paper across the term instead of five papers one at a time. */
    function breakdown(label, keyOf) {
      var by = Object.create(null), order = [];
      missed.forEach(function (q) {
        var k = keyOf(q);
        if (by[k] === undefined) { by[k] = 0; order.push(k); }
        by[k]++;
      });
      if (label) box.appendChild(el("p", "tb-cut", label));
      var ul = document.createElement("ul");
      order.forEach(function (k) {
        ul.appendChild(el("li", null, by[k] + " missed from " + k));
      });
      box.appendChild(ul);
    }

    if (missed.length) {
      if (TERM) {
        breakdown("By block", function (q) { return BLOCK_NAME[q.block] || q.block; });
        breakdown("By question set", function (q) { return q.sourceLabel; });
      } else {
        breakdown(null, function (q) { return q.sourceLabel; });
      }
    }
    var stream = byId("stream");
    stream.parentNode.insertBefore(box, stream);
  }

  function paintTest() {
    var shell = byId("panel-questions");
    if (shell) {
      shell.dataset.view = VIEW;
      shell.dataset.mode = MODE;
      shell.dataset.submitted = TEST.submitted ? "true" : "false";
    }
    var bar = byId("testbar");
    if (!bar) return;
    bar.textContent = "";
    if (MODE !== "test") { bar.hidden = true; clearResult(); return; }
    bar.hidden = false;

    var ids = TEST.ids || [];
    var answered = ids.filter(function (id) { return testChosen(id).length; }).length;

    var head = el("span");
    head.appendChild(el("b", null, "Block of " + ids.length));
    head.appendChild(document.createTextNode(TEST.submitted
      ? " \u00b7 submitted \u00b7 reviewing"
      : " \u00b7 " + answered + " of " + ids.length +
        " answered \u00b7 no feedback until you submit"));
    bar.appendChild(head);

    stopTick();
    if (!TEST.submitted && TEST.limit && TEST.deadline) {
      var cEl = el("span", "tb-clock", clockText(TEST.deadline - Date.now()));
      bar.appendChild(cEl);
      TICK = setInterval(function () {
        if (!TEST.deadline || TEST.submitted) { stopTick(); return; }
        var left = TEST.deadline - Date.now();
        cEl.textContent = clockText(left);
        cEl.dataset.low = left < 60000 ? "1" : "";
        /* Time up marks the paper where it stands. Blanks stay blank, which
           is what an unanswered question on a real paper is. */
        if (left <= 0) { stopTick(); submitTest(); }
      }, 1000);
    }

    if (!TEST.submitted) {
      /* Typed, not chosen from a list, for the same reason the block length is:
         the list offered eight lengths and the paper you are actually sitting
         is 100 minutes or 25. Empty means no limit, which is the default and
         has to stay reachable by clearing the field. */
      var tf = el("div", "tb-time");
      var tlab = document.createElement("label");
      tlab.setAttribute("for", "tb-limit");
      tlab.textContent = "Time";
      var tin = document.createElement("input");
      tin.type = "number";
      tin.id = "tb-limit";
      tin.min = "1";
      tin.step = "1";
      tin.placeholder = "No limit";
      tin.value = TEST.limit ? String(TEST.limit) : "";
      tin.addEventListener("input", function () {
        var v = parseInt(tin.value, 10);
        TEST.limit = (isNaN(v) || v < 1) ? 0 : v;
        /* the clock restarts from now rather than back-dating itself onto a
           block you are already part-way through */
        TEST.deadline = TEST.limit ? Date.now() + TEST.limit * 60000 : null;
        paintTest();
        /* repainting the bar rebuilds this field, so the caret has to be put
           back or it jumps out on every keystroke */
        var back = byId("tb-limit");
        if (back) {
          back.focus();
          try { back.setSelectionRange(back.value.length, back.value.length); }
          catch (e) { /* number inputs refuse this in some browsers */ }
        }
      });
      tf.appendChild(tlab);
      tf.appendChild(tin);
      tf.appendChild(el("span", "tb-unit", "min"));
      bar.appendChild(tf);
    }

    var sf = el("div", "tb-size");
    var lab = document.createElement("label");
    lab.setAttribute("for", "tb-count");
    lab.textContent = "How many?";
    var inp = document.createElement("input");
    inp.type = "number";
    inp.id = "tb-count";
    inp.min = "1";
    inp.step = "1";
    inp.value = String(TEST.size);
    /* repainting the bar rebuilds this field, so the caret has to be put back
       or it jumps out on every keystroke */
    inp.addEventListener("input", function () {
      var v = parseInt(inp.value, 10);
      if (isNaN(v) || v < 1) return;
      TEST.size = v;
      redrawBlock();
      var back = byId("tb-count");
      if (back) {
        back.focus();
        try { back.setSelectionRange(back.value.length, back.value.length); }
        catch (e) { /* number inputs refuse this in some browsers */ }
      }
    });
    sf.appendChild(lab);
    sf.appendChild(inp);
    bar.appendChild(sf);

    var btn = el("button", "tb-btn", TEST.submitted ? "New block" : "Submit block");
    btn.type = "button";
    btn.addEventListener("click", function () {
      if (TEST.submitted) { redrawBlock(); toTop(); } else submitTest();
    });
    bar.appendChild(btn);

    /* A block shrunk to fit the pool says so, here, beside the count. Clamping
       in silence is indistinguishable from a control that does nothing. */
    if (TEST.asked > ids.length) {
      bar.appendChild(el("span", "tb-note",
        "You asked for " + TEST.asked + ". These filters match " + TEST.poolN +
        " auto-markable question" + (TEST.poolN === 1 ? "" : "s") +
        ", so the block is " + ids.length + ". Widen the filters for a longer one."));
    }
    paintResult();
  }

  function paintPagebar(ids) {
    var bar = byId("pagebar");
    if (!bar) return;
    bar.textContent = "";
    if (VIEW !== "paged" || !ids.length) { bar.hidden = true; return; }
    bar.hidden = false;
    /* the position bar and the pager say the same thing; one of them goes */
    var pb = byId("posbar");
    if (pb) pb.hidden = true;

    var prev = el("button", "pg-btn", "\u2190 Previous");
    prev.type = "button";
    prev.disabled = pageIdx === 0;
    prev.addEventListener("click", function () { pageIdx--; applyFilters(); showPage(); });
    bar.appendChild(prev);

    bar.appendChild(el("span", "pg-pos", (pageIdx + 1) + " of " + ids.length));

    var atEnd = pageIdx === ids.length - 1;
    if (MODE === "test" && !TEST.submitted && atEnd) {
      var sub = el("button", "pg-btn primary", "Submit block");
      sub.type = "button";
      sub.addEventListener("click", submitTest);
      bar.appendChild(sub);
    } else {
      var next = el("button", "pg-btn", "Next \u2192");
      next.type = "button";
      next.disabled = atEnd;
      next.addEventListener("click", function () { pageIdx++; applyFilters(); showPage(); });
      bar.appendChild(next);
    }
  }

  /* ---------- where you are in the stream ---------- */

  /* The stream runs from the first question to the last in one scroll - 279 of
     them in endo - so the bar pinned to the bottom of the viewport is the only
     thing that says where you are, and the only way back to the question you
     were on before you scrolled off to check something.

     Position is read from an IntersectionObserver rather than measured on
     scroll. Asking this many nodes where they are on every scroll event costs
     frames, and a hidden question is not rendered and so never intersects,
     which means the filters fall out of it for free. */

  var VISIBLE = [];                  // qids passing the filters, in stream order
  var VINDEX = Object.create(null);  // qid -> its place in VISIBLE
  var inView = Object.create(null);  // qids currently crossing the sight line
  var CURRENT = null;                // the question at the top of the viewport
  var ANCHOR = null;                 // the question to offer a way back to
  var RESUMING = false;              // showing the reopen offer, not the marker
  var posReady = false;
  var scrollQueued = false;

  /* read off the DOM, not off QUESTIONS: the stream is built family by family,
     so its order is not the order the JSON happens to arrive in */
  function indexVisible() {
    VISIBLE = [];
    VINDEX = Object.create(null);
    [].forEach.call(document.querySelectorAll("#stream .q"), function (art) {
      if (art.hidden) return;
      VINDEX[art.dataset.qid] = VISIBLE.length;
      VISIBLE.push(art.dataset.qid);
    });
  }

  function topmostInView() {
    var best = null, bestAt = Infinity;
    Object.keys(inView).forEach(function (qid) {
      var i = VINDEX[qid];
      if (i !== undefined && i < bestAt) { bestAt = i; best = qid; }
    });
    return best;
  }

  function onIntersect(entries) {
    entries.forEach(function (e) {
      var qid = e.target.dataset.qid;
      if (e.isIntersecting) inView[qid] = true;
      else delete inView[qid];
    });
    var top = topmostInView();
    if (top) CURRENT = top;   // between two questions, the last one still holds
    paintPos();
  }

  /* the stream runs to hundreds of questions, so the bar owes you the way
     out of it as well as the way around it. It hides itself once you land. */
  function scrollToY(y) {
    var still = window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    try { window.scrollTo({ top: y, behavior: still ? "auto" : "smooth" }); }
    catch (e) { window.scrollTo(0, y); }
  }

  function toTop() { scrollToY(0); }

  /* Paging used to call toTop, which threw the whole document to 0 on every
     single Next - up past the masthead, the tabs, the how-to and the toolbar.
     In this view the stream is one question tall, so there was never anything
     up there worth being sent to, and the jump was the loudest thing on the
     page.

     Two changes. It scrolls to the QUESTION - taking the week and lecture
     headings above it when they are showing, since those are its label - and
     it does nothing at all when the question's top is already on screen,
     which after a short stem is most of the time. Answering a question and
     pressing Next should leave the page where it is. */
  function showPage() {
    var ids = inPlayIds(), art = ids.length ? byId("q-" + ids[pageIdx]) : null;
    if (!art) return;

    var target = art, p = art.previousElementSibling;
    while (p && !p.hidden &&
           (p.classList.contains("lecbar") || p.classList.contains("weekbar"))) {
      target = p;
      p = p.previousElementSibling;
    }

    var r = target.getBoundingClientRect();
    if (r.top >= 0 && r.top <= window.innerHeight * 0.5) return;
    scrollToY(r.top + window.pageYOffset - 16);
  }

  function goTo(qid) {
    var art = byId("q-" + qid);
    if (!art) return;
    scrollToY(art.getBoundingClientRect().top + window.pageYOffset - 16);
    CURRENT = qid;
    paintPos();
  }

  function step(delta) {
    if (!VISIBLE.length) return;
    var i = (CURRENT && VINDEX[CURRENT] !== undefined) ? VINDEX[CURRENT] : 0;
    var j = i + delta;
    if (j < 0 || j >= VISIBLE.length) return;
    goTo(VISIBLE[j]);
  }

  function setAnchor(qid) {
    ANCHOR = qid;
    RESUMING = false;
    paintPos();
  }

  /* lastTs has been written on every answer all along and read by nothing, so
     the question you last touched costs no new storage and already rides along
     in the JSON backup */
  function resumePoint() {
    var best = null, bestTs = 0;
    Object.keys(progress).forEach(function (qid) {
      if (QMAP[qid] && progress[qid].lastTs > bestTs) {
        bestTs = progress[qid].lastTs;
        best = qid;
      }
    });
    return best;
  }

  function paintMark(at) {
    var mk = byId("pb-mark");
    if (RESUMING && ANCHOR && QMAP[ANCHOR]) {
      mk.hidden = false;
      mk.textContent = "Resume at Q" + QMAP[ANCHOR].num +
                       " \u00b7 " + QMAP[ANCHOR].lecture;
      return;
    }
    // no anchor, filtered away, or near enough that a button would be noise
    if (!ANCHOR || VINDEX[ANCHOR] === undefined || at === null) {
      mk.hidden = true;
      return;
    }
    var away = VINDEX[ANCHOR] - at;
    if (Math.abs(away) < 2) { mk.hidden = true; return; }
    mk.hidden = false;
    mk.textContent = (away < 0 ? "\u2191" : "\u2193") +
                     " back to Q" + QMAP[ANCHOR].num;
  }

  function paintPos() {
    if (!posReady) return;
    var bar = byId("posbar");
    /* out of the way until you are actually into the stream, except when there
       is a spot to reopen at - that offer has to be visible from the top */
    if (!VISIBLE.length || !(RESUMING || window.pageYOffset > 400)) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;

    if (!CURRENT || VINDEX[CURRENT] === undefined) {
      CURRENT = topmostInView() || VISIBLE[0];
    }
    var at = VINDEX[CURRENT] === undefined ? null : VINDEX[CURRENT];
    var q = QMAP[CURRENT];

    byId("pb-where").textContent = q ? (q.weekLabel + " \u00b7 " + q.lecture) : "";
    byId("pb-count").textContent = (at === null ? "\u2013" : String(at + 1)) +
      " / " + VISIBLE.length +
      (anyFilter() ? " shown" : "");
    byId("pb-prev").disabled = at === null || at === 0;
    byId("pb-next").disabled = at === null || at === VISIBLE.length - 1;
    paintMark(at);
  }

  function onScroll() {
    if (scrollQueued) return;
    scrollQueued = true;
    window.requestAnimationFrame(function () {
      scrollQueued = false;
      // scrolling in is answer enough: the offer gives way to the live marker
      if (RESUMING && window.pageYOffset > 240) RESUMING = false;
      paintPos();
    });
  }

  function onKey(e) {
    if (document.querySelector("dialog[open]")) return;   // a dialog has the keyboard
    /* "/" jumps to the search box; portal.js holds the guards, and it is
       asked first because it takes shift where the letters below do not */
    if (search() && search().jumpKey(e, byId("bank-q"), "panel-questions")) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (byId("panel-questions").hidden) return;
    var t = e.target;
    if (t && (t.isContentEditable ||
              /^(input|textarea|select)$/i.test(t.tagName || ""))) return;
    if (e.key === "?") { e.preventDefault(); toggleKeys(); return; }
    if (e.key === "Escape" && KEYHELP && !KEYHELP.hidden) { toggleKeys(false); return; }
    if (e.shiftKey) return;
    /* 1-9 pick that option of the question the bar is on, Enter presses its
       Check or Show answer. Each is a click on the card's own button, so a
       disabled, crossed-out or already answered card behaves exactly as it
       would under the mouse. Enter on a focused button or link is left to
       the browser, which clicks that instead. */
    if (/^[1-9]$/.test(e.key) || e.key === "Enter") {
      var art = keyCard();
      if (!art) return;
      var b = null;
      if (e.key === "Enter") {
        if (t && /^(button|a|summary)$/i.test(t.tagName || "")) return;
        b = [].filter.call(art.querySelectorAll(".actions .btn"), usable)[0] || null;
      } else {
        b = art.querySelectorAll(".opts .opt")[parseInt(e.key, 10) - 1] || null;
        if (b && !usable(b)) b = null;
      }
      if (!b) return;
      e.preventDefault();
      b.click();
      return;
    }
    if (e.key === "j") { e.preventDefault(); step(1); }
    else if (e.key === "k") { e.preventDefault(); step(-1); }
    else if (e.key === "b" && ANCHOR) {
      e.preventDefault();
      RESUMING = false;
      goTo(ANCHOR);
    }
  }

  function usable(b) { return !b.disabled && b.offsetParent !== null; }

  /* The card the keys act on: the one the bar is counting, or in a stream
     not yet scrolled, the first one showing. */
  function keyCard() {
    var id = CURRENT || (VISIBLE.length ? VISIBLE[0] : null);
    var art = id ? byId("q-" + id) : null;
    return art && art.offsetParent !== null ? art : null;
  }

  /* The keys, listed. "?" or the bar's ? button opens it, and Escape, the
     button or a click anywhere else closes it. Built on first use so a page
     cached from before it shipped gets it too. */
  var KEYHELP = null;
  var KEYS = [
    ["1\u20139", "Pick that option"],
    ["Enter", "Check answer / Show answer"],
    ["j", "Next question"],
    ["k", "Previous question"],
    ["b", "Back to where you were"],
    ["/", "Search the bank"],
    ["?", "This list"]
  ];

  function toggleKeys(open) {
    if (!KEYHELP) {
      KEYHELP = el("div", "keyhelp");
      KEYHELP.id = "keyhelp";
      KEYHELP.hidden = true;
      KEYHELP.setAttribute("role", "dialog");
      KEYHELP.setAttribute("aria-label", "Keyboard shortcuts");
      KEYHELP.appendChild(el("p", "keyhelp-h", "Keyboard shortcuts"));
      var dl = el("dl");
      KEYS.forEach(function (k) {
        var dt = el("dt");
        dt.appendChild(el("kbd", null, k[0]));
        dl.appendChild(dt);
        dl.appendChild(el("dd", null, k[1]));
      });
      KEYHELP.appendChild(dl);
      document.body.appendChild(KEYHELP);
      document.addEventListener("click", function (e) {
        if (KEYHELP.hidden || KEYHELP.contains(e.target)) return;
        if (e.target.closest && e.target.closest("#pb-keys")) return;
        toggleKeys(false);
      });
    }
    var show = open === undefined ? KEYHELP.hidden : open;
    KEYHELP.hidden = !show;
    var btn = byId("pb-keys");
    if (btn) btn.setAttribute("aria-expanded", show ? "true" : "false");
  }

  /* a browser without IntersectionObserver gets the stream exactly as it was,
     which is better than a bar that cannot say where it is */
  function initPos() {
    if (!window.IntersectionObserver) return;
    posReady = true;

    // the sight line is the top fifth of the viewport
    var obs = new window.IntersectionObserver(onIntersect,
      { rootMargin: "0px 0px -80% 0px" });
    [].forEach.call(document.querySelectorAll("#stream .q"), function (art) {
      obs.observe(art);
    });

    byId("pb-top").addEventListener("click", toTop);
    byId("pb-prev").addEventListener("click", function () { step(-1); });
    byId("pb-next").addEventListener("click", function () { step(1); });
    /* the ? button joins the bar's steps; CSS shows it only where there is
       a keyboard to speak of (a fine pointer that can hover) */
    var kb = el("button", "pb-step pb-keys", "?");
    kb.id = "pb-keys";
    kb.type = "button";
    kb.title = "Keyboard shortcuts (?)";
    kb.setAttribute("aria-label", "Keyboard shortcuts");
    kb.setAttribute("aria-expanded", "false");
    kb.addEventListener("click", function () { toggleKeys(); });
    byId("pb-next").parentNode.appendChild(kb);
    byId("pb-mark").addEventListener("click", function () {
      if (!ANCHOR) return;
      RESUMING = false;
      goTo(ANCHOR);
    });
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("keydown", onKey);

    var r = resumePoint();
    if (r && matches(r)) { ANCHOR = r; RESUMING = true; }
    paintPos();
  }

  /* ---------- rail ---------- */

  var STATUS_DEFS = [
    { k: "all", label: "All" },
    { k: "unseen", label: "Unseen" },
    { k: "wrong", label: "Wrong", cls: "wrongish" },
    { k: "due", label: "Due for review", title: "Questions you got wrong, back on a 1, 3, 7 and 21 day schedule" },
    { k: "correct", label: "Correct" },
    { k: "starred", label: "Starred", cls: "starish" },
    { k: "noted", label: "Your note" }
  ];

  /* Weeks come off the questions rather than off BLOCK.weeks: that is a
     display string ("1–3"), and a block can carry a question that belongs to
     no week at all. That chip reads "No week", never "Off-curriculum", since
     Off-curriculum is a question set of its own and every question in it has
     a week. Numbers, not labels - the same week is labelled differently by
     each family, so the labels would split it. */
  function weekKey(q) { return q.week === null ? "off" : String(q.week); }

  function weekDefs() {
    var n = Object.create(null), order = [];
    QUESTIONS.forEach(function (q) {
      var k = weekKey(q);
      if (n[k] === undefined) { n[k] = 0; order.push(k); }
      n[k]++;
    });
    order.sort(function (a, b) {
      if (a === "off") return 1;
      if (b === "off") return -1;
      return Number(a) - Number(b);
    });
    var defs = [{ k: "all", label: "All", n: QUESTIONS.length }];
    order.forEach(function (k) {
      defs.push({ k: k, label: k === "off" ? "No week" : "Week " + k, n: n[k] });
    });
    return defs;
  }

  /* Spelled out here rather than derived from the tag, so a chip can be worded
     independently of the tag every question carries. An unknown tag still
     renders, capitalised. */
  var TAG_NAMES = { anatomy: "Anatomy" };

  function tagTitle(k) {
    return TAG_NAMES[k] || (k.charAt(0).toUpperCase() + k.slice(1));
  }

  /* Empty for a block with nothing tagged, which is what hides the group:
     endo has the anatomy strand, the other four have nothing yet. */
  function tagDefs() {
    var n = Object.create(null), order = [];
    QUESTIONS.forEach(function (q) {
      tagsOf(q).forEach(function (k) {
        if (n[k] === undefined) { n[k] = 0; order.push(k); }
        n[k]++;
      });
    });
    if (!order.length) return [];
    order.sort();
    var defs = [{ k: "all", label: "All", n: QUESTIONS.length }];
    order.forEach(function (k) { defs.push({ k: k, label: tagTitle(k), n: n[k] }); });
    return defs;
  }

  /* Every tally below skips its own group and applies the other three, in one
     pass. Before this, the numbers went wrong the moment a second filter was
     on: picking Wrong still offered "Week 1 195" when only a handful of those
     were wrong, and the week counts were written once at build and never
     repainted at all. */
  function facetCounts() {
    var blk = Object.create(null), fam = Object.create(null);
    var week = Object.create(null), tag = Object.create(null);
    var status = { all: 0, unseen: 0, wrong: 0, correct: 0, starred: 0, noted: 0, due: 0 };
    var blkAll = 0, famAll = 0, weekAll = 0, tagAll = 0, shown = 0;
    QUESTIONS.forEach(function (q) {
      var b = blockOk(q), f = famOk(q), w = weekOk(q), t = tagOk(q);
      var sOk = statusOk(q), wk, st;
      /* the search narrows every count the same way the other facets do,
         and it has no dropdown of its own to count for */
      if (!searchOk(q) || !lectureOk(q)) return;
      if (f && w && t && sOk) {
        blk[q.block] = (blk[q.block] || 0) + 1;
        blkAll++;
      }
      if (b && w && t && sOk) {
        fam[q.family] = (fam[q.family] || 0) + 1;
        famAll++;
      }
      if (b && f && t && sOk) {
        wk = weekKey(q);
        week[wk] = (week[wk] || 0) + 1;
        weekAll++;
      }
      if (b && f && w && sOk) {
        /* a question with two tags counts under each, so these never sum to
           tagAll - the same way the week chips are a partition and these are
           not */
        tagsOf(q).forEach(function (k) { tag[k] = (tag[k] || 0) + 1; });
        tagAll++;
      }
      if (b && f && w && t) {
        st = stateOf(q.qid);
        status.all++;
        if (st === "unseen") status.unseen++;
        else if (st === "wrong") status.wrong++;
        else status.correct++;
        if (isStarred(q.qid)) status.starred++;
        if (hasMemo(q.qid)) status.noted++;
        if (statusIs(q, "due")) status.due++;
      }
      if (b && f && w && t && sOk) shown++;
    });
    return {
      blk: blk, blkAll: blkAll,
      fam: fam, famAll: famAll,
      week: week, weekAll: weekAll,
      tag: tag, tagAll: tagAll,
      status: status, shown: shown
    };
  }

  /* Four independent filters and, without this, nothing anywhere saying which
     of them emptied the stream - the answer had to be hunted across all four
     groups. It matters more now than it did in the rail: a closed dropdown
     hides its count, so this row is the only thing standing between you and a
     filtered view that looks unfiltered. */
  function paintApplied(shown) {
    var box = byId("applied");
    if (!box) return;          // a page cached from before this shipped

    var live = [];

    /* One chip per PICKED value, not one per group. Two weeks means two
       chips, each of which drops only itself - the collapsed button can only
       say "2 weeks", so this row is where the second week is named and where
       it can be taken back off without reopening anything. */
    function chips(name, labelFor) {
      filters[name].forEach(function (k) {
        live.push({
          label: labelFor(k),
          clear: function () {
            filters[name] = filters[name].filter(function (x) { return x !== k; });
          }
        });
      });
    }

    chips("block", function (k) { return BLOCK_NAME[k] || k; });
    chips("family", function (k) { return FAM_NAME[k] || k; });
    chips("week", function (k) { return WEEK_LABEL[k] || ("Week " + k); });
    chips("tag", function (k) { return TAG_LABEL[k] || k; });
    chips("status", function (k) { return STATUS_LABEL[k] || k; });
    chips("lecture", function (k) { return "Lecture: " + (LECTURE_NAME[k] || k); });
    if (searchOn()) {
      live.push({
        label: "\u201c" + filters.search.replace(/^\s+|\s+$/g, "") + "\u201d",
        clear: function () { filters.search = ""; syncSearchBox(); }
      });
    }

    box.hidden = live.length === 0;
    box.textContent = "";
    if (!live.length) return;

    var head = el("div", "applied-h");
    head.appendChild(el("span", null, "Active filters"));
    head.appendChild(el("span", "res", shown + (shown === 1 ? " question" : " questions")));
    box.appendChild(head);

    var list = el("div", "applied-list");
    live.forEach(function (item) {
      var b = el("button", "fchip");
      b.type = "button";
      b.setAttribute("aria-label", "Remove the " + item.label + " filter");
      b.appendChild(el("span", null, item.label));
      b.appendChild(el("span", "x", "\u00d7"));
      b.addEventListener("click", function () { item.clear(); writeHash(); applyFilters(); });
      list.appendChild(b);
    });

    var ca = el("button", "clear-all", "Clear all");
    ca.type = "button";
    ca.addEventListener("click", function () {
      clearFilters();
      writeHash();
      applyFilters();
    });
    list.appendChild(ca);

    box.appendChild(list);
  }

  /* An option worth zero is disabled rather than left live, which is what the
     family rows have always done and the chips never did. The one exception is
     an option already ticked: disabling that would trap you in it.

     The collapsed button prints c.shown for every facet, and that is not a
     shortcut - "the questions passing the other three groups AND this one" IS
     the whole filtered stream, whichever facet you ask from. Summing the
     ticked options would be wrong the moment two of them overlap, which is
     exactly what Wrong + Starred does. */
  function paintBar() {
    var c = facetCounts();

    paintMulti("f-block", c.shown, c.blkAll,
               function (k) { return c.blk[k] || 0; }, null);
    paintMulti("f-family", c.shown, c.famAll,
               function (k) { return c.fam[k] || 0; },
               function (k) { return FAM_TOTAL[k] === 0; });
    paintMulti("f-week", c.shown, c.weekAll,
               function (k) { return c.week[k] || 0; }, null);
    paintMulti("f-tag", c.shown, c.tagAll,
               function (k) { return c.tag[k] || 0; }, null);
    paintMulti("f-status", c.shown, c.status.all,
               function (k) { return c.status[k] || 0; }, null);

    paintApplied(c.shown);
    if (RESET_SHOWN_IDLE) RESET_SHOWN_IDLE();
  }

  /* The off-curriculum set is kept to be drilled, not to be counted: the
     scoreboard measures the course, so it leaves those questions out of the
     total and the score alike. A star still counts, since starring is the
     reader's own choice. */
  function onCurriculum(q) { return q.family !== "offcurriculum"; }

  function paintStats() {
    var attempted = 0, wrong = 0, starred = 0, ok = 0;
    QUESTIONS.forEach(function (q) {
      var st = stateOf(q.qid);
      if (st !== "unseen" && onCurriculum(q)) {
        attempted++;
        if (st === "wrong") wrong++; else ok++;
      }
      if (isStarred(q.qid)) starred++;
    });
    byId("sc-done").textContent = attempted;
    byId("sc-first").textContent = attempted ? Math.round(ok / attempted * 100) + "%" : "–";
    byId("sc-wrong").textContent = wrong;
    byId("sc-star").textContent = starred;
    paintBar();
    paintInsights();
  }

  /* ---------- your weak spots ---------- */

  /* Every answer has been stored with its time and its verdict since the bank
     began, and the scoreboard only ever read four totals back out of that.
     This panel reads the rest: which lectures you get wrong, how much you have
     done lately, and where to go next. It is drawn from progress alone, so it
     needs no new data and nothing leaves the browser.

     Built once at boot and repainted after every answer through paintStats,
     but only while it is open: a closed panel costs nothing. Every paint is
     inside a try, because this is a view of the bank and must never be the
     thing that takes the bank down. */
  var INS = null;
  var INS_OPEN_KEY = "pc-insights";
  var INS_DAYS = 28;
  var INS_PENDING = false;

  /* a reader's own choice to fold the panel away is remembered per browser;
     storage refusing to answer leaves it open */
  function insightsWanted() {
    try { return window.localStorage.getItem(INS_OPEN_KEY) !== "closed"; }
    catch (e) { return true; }
  }

  function buildInsights() {
    var bar = byId("qbar");
    if (!bar || !bar.parentNode) return;
    try {
      var box = document.createElement("details");
      box.className = "insights";
      box.id = "insights";
      if (insightsWanted()) box.open = true;
      var sum = el("summary", "ins-sum");
      sum.appendChild(el("span", "ins-title", "Your weak spots"));
      var line = el("span", "ins-line");
      sum.appendChild(line);
      box.appendChild(sum);
      var body = el("div", "ins-body");
      box.appendChild(body);
      box.addEventListener("toggle", function () {
        try { window.localStorage.setItem(INS_OPEN_KEY, box.open ? "open" : "closed"); }
        catch (e) { /* the choice just is not remembered */ }
        if (box.open) paintInsights();
      });
      bar.parentNode.insertBefore(box, bar.nextSibling);
      INS = { box: box, line: line, body: body };
    } catch (e) {
      INS = null;
    }
  }

  /* one paint per frame however many answers land in it: "reset all" writes
     hundreds of records in one go and calls paintStats for each */
  function paintInsights() {
    if (!INS || INS_PENDING) return;
    INS_PENDING = true;
    var go = function () {
      INS_PENDING = false;
      try { drawInsights(); }
      catch (e) {
        INS.body.textContent = "";
        INS.body.appendChild(el("p", "ins-empty",
          "This summary could not be drawn. Every question still works."));
      }
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(go);
    else window.setTimeout(go, 0);
  }

  function dayStart(ts) {
    var d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function pct(n, of) { return of ? Math.round(n / of * 100) : 0; }

  /* the same verdict the scoreboard counts: a question's latest state */
  function lectureStats() {
    var lec = Object.create(null), order = [];
    QUESTIONS.forEach(function (q) {
      if (!onCurriculum(q)) return;
      var st = stateOf(q.qid);
      lectureKeysOf(q).forEach(function (k) {
        var s = lec[k];
        if (!s) {
          s = lec[k] = { key: k, name: LECTURE_NAME[k] || k, week: LECTURE_WEEK[k] || "off",
                         total: 0, done: 0, right: 0, wrong: 0 };
          order.push(s);
        }
        s.total++;
        if (st === "correct") { s.done++; s.right++; }
        else if (st === "wrong") { s.done++; s.wrong++; }
      });
    });
    return order;
  }

  /* weeks in course order, the questions without one last; lectures within a
     week by their number where they have one */
  function byWeek(stats) {
    var weeks = Object.create(null), keys = [];
    stats.forEach(function (s) {
      if (!weeks[s.week]) { weeks[s.week] = []; keys.push(s.week); }
      weeks[s.week].push(s);
    });
    keys.sort(function (a, b) {
      if (a === "off") return 1;
      if (b === "off") return -1;
      return Number(a) - Number(b);
    });
    return keys.map(function (w) {
      var list = weeks[w].slice().sort(function (a, b) {
        var na = parseFloat(a.name), nb = parseFloat(b.name);
        if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
        if (isNaN(na) !== isNaN(nb)) return isNaN(na) ? 1 : -1;
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      });
      return { week: w, lectures: list };
    });
  }

  /* answers per day over the last INS_DAYS days, from every attempt kept:
     a question answered twice is two answers, which is what "how much did I
     do" means */
  function activity() {
    var today = dayStart(Date.now()), first = today - (INS_DAYS - 1) * 864e5;
    var days = [];
    for (var i = 0; i < INS_DAYS; i++) days.push({ right: 0, wrong: 0 });
    Object.keys(progress).forEach(function (qid) {
      var q = QMAP[qid];
      if (!q || !onCurriculum(q)) return;
      attemptsOf(qid).forEach(function (a) {
        if (!a || typeof a.ts !== "number") return;
        var d = dayStart(a.ts);
        if (d < first || d > today) return;
        var slot = days[Math.round((d - first) / 864e5)];
        if (!slot) return;
        if (a.correct) slot.right++; else slot.wrong++;
      });
    });
    return { first: first, days: days };
  }

  /* Five lectures to go back to: enough answered to mean something, then the
     lowest share right, then the most wrong. A lecture you have barely
     started is not a weak spot yet, it is just unstarted. */
  function reviewNext(stats) {
    return stats.filter(function (s) { return s.done >= 3 && s.wrong > 0; })
      .sort(function (a, b) {
        var pa = a.right / a.done, pb = b.right / b.done;
        if (pa !== pb) return pa - pb;
        return b.wrong - a.wrong;
      })
      .slice(0, 5);
  }

  function focusLecture(key, wrongOnly) {
    if (MODE === "test") setMode("tutor");
    clearFilters();
    filters.lecture = [key];
    if (wrongOnly) filters.status = ["wrong"];
    writeHash();
    afterFilterChange();
    var bar = byId("qbar");
    if (bar && bar.scrollIntoView) bar.scrollIntoView({ block: "start" });
  }

  function startReview() {
    if (MODE === "test") setMode("tutor");
    clearFilters();
    filters.status = ["due"];
    writeHash();
    afterFilterChange();
    var bar = byId("qbar");
    if (bar && bar.scrollIntoView) bar.scrollIntoView({ block: "start" });
  }

  /* the queue's one line: what is due now and what is coming, with the way
     in. Nothing due yet still says when the next ones land, so the schedule
     is visible before it has anything to ask. */
  function drawQueue(queue) {
    var wrap = el("div", "ins-queue" + (queue.due ? " has-due" : ""));
    var txt = el("p", "ins-qtxt");
    if (queue.due) {
      txt.appendChild(el("b", null, String(queue.due)));
      txt.appendChild(document.createTextNode(
        (queue.due === 1 ? " question you missed is" : " questions you missed are") +
        " due for review today."));
    } else {
      txt.appendChild(document.createTextNode("Nothing due for review today."));
    }
    if (queue.soon) {
      txt.appendChild(document.createTextNode(" " + queue.soon +
        (queue.soon === 1 ? " more comes" : " more come") + " back this week."));
    }
    if (!queue.due && !queue.soon) {
      txt.appendChild(document.createTextNode(
        " A question you get wrong comes back after 1, 3, 7 and 21 days until you get it right four times running."));
    }
    wrap.appendChild(txt);
    if (queue.due) {
      var go = el("button", "ins-go", "Start review");
      go.type = "button";
      go.addEventListener("click", startReview);
      wrap.appendChild(go);
    }
    return wrap;
  }

  function heatClass(s) {
    if (!s.done) return "is-unseen";
    var p = s.right / s.done;
    if (p >= 0.8) return "is-good";
    if (p >= 0.5) return "is-mid";
    return "is-bad";
  }

  function svgEl(tag, attrs) {
    var n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }

  function drawActivity(act) {
    var wrap = el("div", "ins-card ins-activity");
    var total = 0, right = 0, peak = 0, lastWeek = 0, lastWeekRight = 0;
    act.days.forEach(function (d, i) {
      var n = d.right + d.wrong;
      total += n; right += d.right;
      if (n > peak) peak = n;
      if (i >= INS_DAYS - 7) { lastWeek += n; lastWeekRight += d.right; }
    });
    wrap.appendChild(el("h3", "ins-h", "Last four weeks"));
    var nums = el("p", "ins-nums");
    nums.appendChild(el("b", null, String(lastWeek)));
    nums.appendChild(document.createTextNode(
      (lastWeek === 1 ? " answer" : " answers") + " in the last 7 days" +
      (lastWeek ? ", " + pct(lastWeekRight, lastWeek) + "% right" : "") + "."));
    wrap.appendChild(nums);
    if (!total) {
      wrap.appendChild(el("p", "ins-empty", "Nothing answered in the last four weeks yet."));
      return wrap;
    }

    var W = 560, H = 120, top = 8, base = 96, gap = 3;
    var bw = (W - gap * (INS_DAYS - 1)) / INS_DAYS;
    var svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, "class": "ins-bars",
                             role: "img",
                             "aria-label": total + " answers in the last four weeks, " +
                               pct(right, total) + "% right, at most " + peak + " in one day" });
    svg.appendChild(svgEl("line", { x1: 0, x2: W, y1: base + 0.5, y2: base + 0.5, "class": "ins-axis" }));
    act.days.forEach(function (d, i) {
      var n = d.right + d.wrong;
      if (!n) return;
      var x = i * (bw + gap), hr = (base - top) * d.right / peak,
          hw = (base - top) * d.wrong / peak;
      var g = svgEl("g", {});
      var when = new Date(act.first + i * 864e5);
      var t = svgEl("title", {});
      t.textContent = when.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) +
        ": " + n + (n === 1 ? " answer, " : " answers, ") + d.right + " right";
      g.appendChild(t);
      if (hr > 0) g.appendChild(svgEl("rect", { x: x, y: base - hr, width: bw, height: hr, "class": "ins-right" }));
      if (hw > 0) g.appendChild(svgEl("rect", { x: x, y: base - hr - hw, width: bw, height: hw, "class": "ins-wrong" }));
      svg.appendChild(g);
    });
    var lab = function (x, anchor, text) {
      var n = svgEl("text", { x: x, y: H - 4, "text-anchor": anchor, "class": "ins-tick" });
      n.textContent = text;
      svg.appendChild(n);
    };
    lab(0, "start", "4 weeks ago");
    lab(W, "end", "Today");
    wrap.appendChild(svg);
    var key = el("p", "ins-key");
    key.appendChild(el("span", "sw sw-right"));
    key.appendChild(document.createTextNode("Right "));
    key.appendChild(el("span", "sw sw-wrong"));
    key.appendChild(document.createTextNode("Wrong"));
    wrap.appendChild(key);
    return wrap;
  }

  function drawNext(list) {
    var wrap = el("div", "ins-card ins-next");
    wrap.appendChild(el("h3", "ins-h", "Review next"));
    if (!list.length) {
      wrap.appendChild(el("p", "ins-empty",
        "Answer at least three questions from a lecture and the ones you find hardest show up here."));
      return wrap;
    }
    var ol = el("ol", "ins-list");
    list.forEach(function (s) {
      var li = el("li");
      var name = el("span", "ins-lec", s.name);
      var meta = el("span", "ins-meta",
        (s.week === "off" ? "" : "Week " + s.week + " · ") +
        s.right + " of " + s.done + " right");
      var go = el("button", "ins-go", "Redo " + s.wrong + " wrong");
      go.type = "button";
      go.addEventListener("click", function () { focusLecture(s.key, true); });
      var all = el("button", "ins-go is-quiet", "All " + s.total);
      all.type = "button";
      all.setAttribute("aria-label", "Show all " + s.total + " questions from " + s.name);
      all.addEventListener("click", function () { focusLecture(s.key, false); });
      var txt = el("span", "ins-txt");
      txt.appendChild(name);
      txt.appendChild(meta);
      li.appendChild(txt);
      var acts = el("span", "ins-acts");
      acts.appendChild(go);
      acts.appendChild(all);
      li.appendChild(acts);
      ol.appendChild(li);
    });
    wrap.appendChild(ol);
    return wrap;
  }

  function drawHeat(weeks) {
    var wrap = el("div", "ins-card ins-heat");
    wrap.appendChild(el("h3", "ins-h", "Every lecture, by week"));
    var key = el("p", "ins-key");
    [["is-good", "80% or more right"], ["is-mid", "50 to 79%"],
     ["is-bad", "under 50%"], ["is-unseen", "not started"]].forEach(function (p) {
      key.appendChild(el("span", "sw " + p[0]));
      key.appendChild(document.createTextNode(p[1] + " "));
    });
    wrap.appendChild(key);
    var grid = el("div", "ins-grid"), lastBlock = null;
    weeks.forEach(function (w) {
      /* the pooled page runs twenty weeks, so each block names itself where
         its first week starts */
      var blk = TERM && w.week !== "off" ? blockForWeek(Number(w.week)) : null;
      if (blk && blk !== lastBlock) {
        lastBlock = blk;
        grid.appendChild(el("p", "ins-blk", BLOCK_NAME[blk] || blk));
      }
      var row = el("div", "ins-row");
      row.appendChild(el("span", "ins-wk", w.week === "off" ? "Other" : "Wk " + w.week));
      var cells = el("span", "ins-cells");
      w.lectures.forEach(function (s) {
        var b = el("button", "ins-cell " + heatClass(s));
        b.type = "button";
        var num = /^(\d+(?:\.\d+)?)\s*-/.exec(s.name);
        b.textContent = num ? num[1] : "•";
        var said = s.name + ": " + (s.done
          ? s.right + " of " + s.done + " right, " + s.done + " of " + s.total + " answered"
          : "none of " + s.total + " answered");
        b.title = said;
        b.setAttribute("aria-label", said + ". Show these questions.");
        b.addEventListener("click", function () { focusLecture(s.key, false); });
        cells.appendChild(b);
      });
      row.appendChild(cells);
      grid.appendChild(row);
    });
    wrap.appendChild(grid);
    return wrap;
  }

  function drawInsights() {
    if (!INS) return;
    var stats = lectureStats(), done = 0, right = 0;
    QUESTIONS.forEach(function (q) {
      if (!onCurriculum(q)) return;
      var st = stateOf(q.qid);
      if (st === "correct") { done++; right++; }
      else if (st === "wrong") done++;
    });
    var next = reviewNext(stats), queue = queueCounts();
    INS.line.textContent = !done ? "Answer a few questions to see where you stand"
      : queue.due ? queue.due + (queue.due === 1 ? " question" : " questions") + " due for review"
      : next.length ? "Weakest: " + next[0].name + " (" + pct(next[0].right, next[0].done) + "% right)"
      : done + " answered, " + pct(right, done) + "% right";
    if (!INS.box.open) return;

    var body = INS.body;
    body.textContent = "";
    if (!stats.length) {
      body.appendChild(el("p", "ins-empty", "No questions are loaded for this page."));
      return;
    }
    /* a fresh browser gets one line rather than an empty chart and a map of
       two hundred blank squares */
    if (!done) {
      body.appendChild(el("p", "ins-empty",
        "Nothing answered yet. As you go, this shows the lectures you miss most, what you have done in the last four weeks, and every lecture coloured by how you are doing."));
      return;
    }
    body.appendChild(drawQueue(queue));
    var top = el("div", "ins-top");
    top.appendChild(drawNext(next));
    top.appendChild(drawActivity(activity()));
    body.appendChild(top);
    body.appendChild(drawHeat(byWeek(stats)));
  }

  /* ---------- boot ---------- */

  /* the eyebrow is written by pom2.js instead - it has to be right even when
     the page opens on the notes tab and none of this has run */
  function buildMasthead() {
    byId("sc-of").textContent = "/" + QUESTIONS.filter(onCurriculum).length;
  }

  /* ---------- the facet dropdowns ---------- */

  /* One control per facet, options built once, their live counts rewritten by
     paintBar - so a count still rides on the option the way it used to ride on
     the chip, which is the one real thing a collapsed dropdown hides.

     These were <select>s until weeks 1 AND 2 turned out to be a thing people
     ask for. A native <select multiple> can do it, but it is a scrolling list
     box that wants ctrl-click and eats half the toolbar's height, so each
     facet is now a button that opens a panel of checkboxes. The button still
     reads like the select it replaces - one ticked option prints its own name
     - and only falls back to "2 weeks" when the names would not fit. The
     applied chips underneath are where they get named and dropped one at a
     time.

     Nothing ticked means everything, so the "All ..." row at the top clears
     rather than being a fifth checkbox to keep mutually exclusive. */
  var MSEL = Object.create(null);
  var OPEN_MSEL = null;
  var MSEL_DOC = false;

  function closeMsel(refocus) {
    if (!OPEN_MSEL) return;
    var m = OPEN_MSEL;
    OPEN_MSEL = null;
    m.pop.hidden = true;
    m.btn.setAttribute("aria-expanded", "false");
    if (refocus) m.btn.focus();
  }

  function toggleMsel(m) {
    if (OPEN_MSEL === m) { closeMsel(false); return; }
    closeMsel(false);
    OPEN_MSEL = m;
    m.pop.hidden = false;
    m.btn.setAttribute("aria-expanded", "true");
  }

  /* One panel open at a time; a click anywhere else, or escape, closes it.
     Registered once for the whole bar rather than once per facet. */
  function mselDocHandlers() {
    if (MSEL_DOC) return;
    MSEL_DOC = true;
    document.addEventListener("click", function (e) {
      if (OPEN_MSEL && !OPEN_MSEL.wrap.contains(e.target)) closeMsel(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeMsel(true);
    });
  }

  function buildMulti(id, name, noun, defs) {
    var wrap = byId(id + "-wrap"), btn = byId(id), pop = byId(id + "-pop");
    if (!wrap || !btn || !pop || !defs.length) return null;

    var m = { name: name, noun: noun, wrap: wrap, btn: btn, pop: pop,
              val: byId(id + "-val"), order: [], rows: Object.create(null),
              allLabel: defs[0].label, allRow: null, allN: null };

    var all = el("button", "msel-opt msel-any");
    all.type = "button";
    all.appendChild(el("span", "t", m.allLabel));
    m.allN = el("span", "n");
    all.appendChild(m.allN);
    all.addEventListener("click", function () { setFacet(name, []); });
    pop.appendChild(all);
    m.allRow = all;

    defs.slice(1).forEach(function (d) {
      var row = el("label", "msel-opt"), cnt = el("span", "n");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = d.k;
      row.appendChild(cb);
      row.appendChild(el("span", "t", d.label));
      row.appendChild(cnt);
      if (d.title) row.title = d.title;
      /* read back off the boxes in def order rather than pushed and spliced,
         so the picks stay in panel order however they were ticked */
      cb.addEventListener("change", function () {
        setFacet(name, m.order.filter(function (k) { return m.rows[k].cb.checked; }));
      });
      pop.appendChild(row);
      m.order.push(d.k);
      m.rows[d.k] = { cb: cb, row: row, n: cnt, label: d.label };
    });

    btn.addEventListener("click", function () { toggleMsel(m); });
    MSEL[id] = m;
    mselDocHandlers();
    return m;
  }

  function paintMulti(id, shown, allCount, countFor, gapFor) {
    var m = MSEL[id];
    if (!m) return;
    var picked = filters[m.name], only = null;

    m.order.forEach(function (k) {
      var r = m.rows[k], n = countFor(k), on = picked.indexOf(k) !== -1;
      r.cb.checked = on;
      r.cb.disabled = n === 0 && !on;
      r.n.textContent = (gapFor && gapFor(k)) ? "none" : String(n);
      r.row.dataset.on = on ? "1" : "";
      r.row.dataset.off = r.cb.disabled ? "1" : "";
      if (on && only === null) only = r.label;
    });

    m.allRow.dataset.on = picked.length ? "" : "1";
    m.allN.textContent = String(allCount);

    m.val.textContent = (picked.length === 0 ? m.allLabel
                      : picked.length === 1 ? only
                      : picked.length + " " + m.noun) + " · " + shown;
  }

  function buildBar() {
    /* Only where there is more than one block to choose between. A block page
       ships the same markup and leaves it hidden, so the two pages stay one
       template. */
    if (TERM) {
      var blkCount = {};
      QUESTIONS.forEach(function (q) { blkCount[q.block] = (blkCount[q.block] || 0) + 1; });
      var blkDefs = [{ k: "all", label: "All blocks" }];
      BLOCKS.forEach(function (b) {
        blkDefs.push({ k: b.slug, label: b.n + " \u00b7 " + b.name });
      });
      buildMulti("f-block", "block", "blocks", blkDefs);
      if (byId("f-block-wrap")) byId("f-block-wrap").hidden = false;
    }

    var famCount = {};
    QUESTIONS.forEach(function (q) { famCount[q.family] = (famCount[q.family] || 0) + 1; });

    var famDefs = [{ k: "all", label: "All question sets" }];
    FAMILIES.forEach(function (f) {
      FAM_TOTAL[f.key] = famCount[f.key] || 0;
      FAM_NAME[f.key] = f.name;
      /* the hover line: a set's short tip, or its full blurb where portal.py
         gives no tip (Curriculum Cases, which needs the whole sentence) */
      famDefs.push({ k: f.key, label: f.name, title: f.tip || f.blurb });
    });
    STATUS_DEFS.forEach(function (d) { STATUS_LABEL[d.k] = d.label; });

    buildMulti("f-family", "family", "question sets", famDefs);

    var wd = weekDefs();
    wd.forEach(function (d) { WEEK_LABEL[d.k] = d.label; });
    buildMulti("f-week", "week", "weeks", wd.map(function (d) {
      return { k: d.k, label: d.k === "all" ? "All weeks" : d.label };
    }));

    /* The topic group only earns its slot where something is tagged, so the
       dropdown ships hidden and the block's own data is what reveals it. */
    var td = tagDefs();
    if (td.length) {
      td.forEach(function (d) { TAG_LABEL[d.k] = d.label; });
      buildMulti("f-tag", "tag", "topics", td.map(function (d) {
        return { k: d.k, label: d.k === "all" ? "All topics" : d.label };
      }));
      if (byId("f-tag-wrap")) byId("f-tag-wrap").hidden = false;
    }

    buildMulti("f-status", "status", "statuses", STATUS_DEFS.map(function (d) {
      return { k: d.k, label: d.k === "all" ? "Any status" : d.label, title: d.title };
    }));

    /* The search box. Guarded, because a page cached from before it shipped
       has no box and must keep working. Debounced like the notes tab's: every
       keystroke re-filters the stream and re-walks the text of what is left. */
    var qbox = byId("bank-q"), QT = null;
    if (qbox) {
      qbox.addEventListener("input", function () {
        if (QT) window.clearTimeout(QT);
        QT = window.setTimeout(function () { QT = null; setSearch(qbox.value); }, 150);
      });
      qbox.addEventListener("keydown", function (e) {
        if (e.key === "Escape" || e.keyCode === 27) {
          if (QT) { window.clearTimeout(QT); QT = null; }
          setSearch("");
          return;
        }
        if (e.key === "Enter" || e.keyCode === 13) {
          /* Enter would submit if this box were ever wrapped in a form, and
             the debounce may not have run yet on a fast typist's last key */
          e.preventDefault();
          if (QT) { window.clearTimeout(QT); QT = null; }
          setSearch(qbox.value);
        }
      });
      var qclear = byId("bank-q-clear");
      if (qclear) {
        qclear.addEventListener("click", function () {
          setSearch("");
          qbox.focus();
        });
      }
      /* Whatever is already in the box counts: a query typed while the bank
         was still loading, or one a browser put back on reload. Adopted here
         and applied by start()'s own applyFilters, since the stream does not
         exist yet at this point. */
      if (qbox.value) { filters.search = qbox.value; syncSearchBox(); }
    }

    [].forEach.call(document.querySelectorAll("#view-seg button"), function (b) {
      b.addEventListener("click", function () { setView(b.dataset.view); });
    });
    [].forEach.call(document.querySelectorAll("#order-seg button"), function (b) {
      b.addEventListener("click", function () { setOrder(b.dataset.order); });
    });
    [].forEach.call(document.querySelectorAll("#mode-seg button"), function (b) {
      b.addEventListener("click", function () { setMode(b.dataset.mode); });
    });
    syncSegs();

    // reset only what is on screen right now
    var rs = byId("reset-shown"), rsArmed = false, rsTimer = null;
    function rsIdle() {
      rsArmed = false;
      rs.classList.remove("armed");
      rs.textContent = "Reset the questions shown (" + shownWithProgress().length + ")";
      rs.disabled = shownWithProgress().length === 0;
    }
    rs.addEventListener("click", function () {
      var hit = shownWithProgress();
      if (!hit.length) return;
      if (!rsArmed) {
        rsArmed = true;
        rs.classList.add("armed");
        rs.textContent = "Clear these " + hit.length + ", click to confirm";
        rsTimer = setTimeout(rsIdle, 5000);
        return;
      }
      clearTimeout(rsTimer);
      forgetMany(hit);
      rsIdle();
    });
    RESET_SHOWN_IDLE = rsIdle;

    var ra = byId("reset-all"), armed = false, timer = null;
    function raIdle() {
      armed = false;
      ra.classList.remove("armed");
      ra.textContent = "Reset all progress";
    }
    ra.addEventListener("click", function () {
      if (!armed) {
        armed = true;
        ra.classList.add("armed");
        ra.textContent = TERM
          ? "Erase every answer in all " + BLOCKS.length + " blocks, click to confirm"
          : "Erase every answer in " + BLOCK.name + ", click to confirm";
        timer = setTimeout(raIdle, 5000);
        return;
      }
      clearTimeout(timer);
      raIdle();
      forgetMany(Object.keys(progress).slice());
    });

    buildBackup();
  }

  /* localStorage is per-browser and the browser can clear it, so the progress
     has to be liftable out of here by hand. One file carries every block: the
     browser keeps all of them under the same key prefix, and a page that can
     read its own key can read its neighbours' just as well. */

  var SLUG_OK = /^[a-z0-9][a-z0-9_-]*$/i;

  function readStored(slug) {
    var raw = null;
    try { raw = window.localStorage.getItem(STORE_PREFIX + slug); }
    catch (e) { return null; }
    if (!raw) return null;
    var parsed;
    try { parsed = JSON.parse(raw); }
    catch (e) { return null; }
    return (parsed && typeof parsed === "object") ? parsed : null;
  }

  /* every block this browser has answered anything in, read off the keys rather
     than a list - the block list stays in tools/, and five stays unspecial */
  function everyBlock() {
    var out = {}, i, key, slug, data;
    try {
      for (i = 0; i < window.localStorage.length; i++) {
        key = window.localStorage.key(i);
        if (!key || key.indexOf(STORE_PREFIX) !== 0) continue;
        slug = key.slice(STORE_PREFIX.length);
        data = readStored(slug);
        if (data) out[slug] = data;
      }
    } catch (e) { /* the scan was refused; the open block still lands below */ }
    /* Each block this page runs is exported under its own slug. Memory is laid
       over the scanned stored copy only where it is strictly newer: another tab
       may have written a newer record since this one loaded, and a stored
       record whose qid memory does not hold, such as a retired question's, is
       kept. The page's own slug is not a block on the pooled page ("term"), so
       it is never exported: its progress is every block's, already filed under
       their own slugs. */
    BLOCKS.forEach(function (b) {
      var mem = recordsOf(b.slug), merged = out[b.slug] || {};
      Object.keys(mem).forEach(function (qid) {
        if (!merged[qid] || newer(merged[qid], mem[qid])) merged[qid] = mem[qid];
      });
      if (Object.keys(merged).length) out[b.slug] = merged;
    });
    if (!onThisPage(BLOCK.slug)) delete out[BLOCK.slug];
    return out;
  }

  /* a restore adds and advances, it never erases: a record older than the one
     already here loses. That is what makes restoring a stale file safe, and
     what makes it safe to restore onto a machine already part way through. */
  function newer(have, inc) {
    var a = (have && typeof have.lastTs === "number") ? have.lastTs : -1;
    var b = (inc && typeof inc.lastTs === "number") ? inc.lastTs : 0;
    return b > a;
  }

  function buildBackup() {
    byId("export-progress").addEventListener("click", function () {
      var payload = {
        store: "nsq",
        version: 3,
        exported: new Date().toISOString(),
        blocks: everyBlock(),
        /* memos ride along under their own key, naming the course they came
           from, which is what lets a restore refuse another course's file */
        memos: exportMemos()
      };
      var url = URL.createObjectURL(
        new Blob([JSON.stringify(payload, null, 1)], { type: "application/json" }));
      var a = document.createElement("a");
      a.href = url;
      /* dated, because the browser otherwise stacks these up as (1), (2) and
         there is no telling them apart from the outside */
      a.download = (BLOCK.course || "pom2").toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-progress-" + new Date().toISOString().slice(0, 10) + ".json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });

    var file = byId("import-file");
    byId("import-progress").addEventListener("click", function () { file.click(); });
    file.addEventListener("change", function () {
      var f = file.files && file.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () { restore(String(reader.result)); };
      reader.readAsText(f);
      file.value = "";
    });
  }

  /* a v2 file holds every block at once. A v1 file held one, named beside it -
     those still restore, they just restore the one. */
  function blocksInFile(parsed) {
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.blocks && typeof parsed.blocks === "object") return parsed.blocks;
    if (parsed.progress && typeof parsed.progress === "object") {
      var one = {};
      one[typeof parsed.block === "string" ? parsed.block : BLOCK.slug] = parsed.progress;
      return one;
    }
    return null;
  }

  function restore(text) {
    var parsed;
    try { parsed = JSON.parse(text); }
    catch (e) { note("That file is not valid JSON, so nothing was imported."); return; }

    /* A version 3 file names the course its memos came from. One from
       another course's bank is refused whole: its progress would otherwise
       be written under this course's prefix, where nothing ever reads it.
       A memos key that names no course (an array, no store) is malformed
       rather than foreign: it is ignored and progress restores. Memos are
       imported only when items is an object. */
    var fileMemos = (parsed && typeof parsed === "object" && parsed.memos &&
                     typeof parsed.memos === "object" && !Array.isArray(parsed.memos) &&
                     typeof parsed.memos.store === "string") ? parsed.memos : null;
    if (fileMemos && fileMemos.store !== STORE_PREFIX) {
      note("That file is from another course's question bank, so nothing was imported.");
      return;
    }

    var incoming = blocksInFile(parsed);
    if (!incoming) { note("No progress records found in that file."); return; }

    var got = {}, here = 0, away = 0, elsewhere = [];

    Object.keys(incoming).forEach(function (slug) {
      var set = incoming[slug];
      if (!SLUG_OK.test(slug) || !set || typeof set !== "object") return;

      /* every block this page holds in memory is restored into memory. The
         pooled page is BLOCK.slug "term", which no record carries, and routing
         its blocks through storage instead let the save() below overwrite
         them with the empty copy still in memory. Exports made until this
         change also carry a "term" block, a second copy of every answer, so
         that slug is taken here too: its records go through sanitize and
         newer() like any other. An identical or older copy changes nothing; a
         newer one is applied, and save() files it under its real block. */
      if (onThisPage(slug) || slug === BLOCK.slug) {
        Object.keys(set).forEach(function (qid) {
          var r = sanitize(qid, set[qid]);
          if (r && newer(progress[qid], r)) { progress[qid] = r; got[qid] = true; }
        });
        return;
      }

      /* another block's records go to storage unchecked. Its own page sanitizes
         everything it loads against its own question list, so nothing
         unrecognised can reach the screen, and this page has no list to check
         them against without fetching a second question file. */
      var store = readStored(slug) || {}, n = 0;
      Object.keys(set).forEach(function (qid) {
        var inc = set[qid];
        if (!inc || typeof inc !== "object") return;
        if (newer(store[qid], inc)) { store[qid] = inc; n++; }
      });
      if (!n) return;
      try { window.localStorage.setItem(STORE_PREFIX + slug, JSON.stringify(store)); }
      catch (e) { return; }
      away += n;
      elsewhere.push(slug);
    });

    /* a qid can arrive twice, under its block and under term: count it once */
    here = Object.keys(got).length;

    /* before the early return, so a file whose only news is memos is not
       reported as having changed nothing */
    var fileItems = fileMemos && fileMemos.items && typeof fileMemos.items === "object" &&
                    !Array.isArray(fileMemos.items) ? fileMemos.items : null;
    var mm = fileItems ? importMemos(fileItems) : { changed: 0, restored: 0 };
    var memoRefused = mm === null;
    if (memoRefused) mm = { changed: 0, restored: 0 };

    if (!here && !away && !mm.changed) {
      note(memoRefused
        ? "The notes in that file could not be saved, because the browser refused storage."
        : "Nothing in that file was newer than what is already here, so nothing changed.");
      return;
    }

    /* paintQuestion rebuilds a card from stored progress, and a free question
       opened with Show answer stores none, so repainting for a file whose
       only news is memos would fold those answers shut. Memo changes reach
       the cards through syncMemoCard instead. */
    if (here || away) {
      save();
      QUESTIONS.forEach(function (q) { paintQuestion(q.qid); });
    }
    if (mm.changed) QUESTIONS.forEach(function (q) { syncMemoCard(q.qid); });
    paintStats();
    applyFilters();

    var parts = [];
    if (here || away) {
      var msg = here + " question" + (here === 1 ? "" : "s") + " restored in " + BLOCK.name + ".";
      if (away) {
        msg += " Another " + away + " in " + elsewhere.join(", ") +
               ", which appear when you open those blocks.";
      }
      parts.push(msg);
    }
    if (mm.restored) parts.push(mm.restored + " note" + (mm.restored === 1 ? "" : "s") + " restored.");
    else if (mm.changed) parts.push("Your notes were brought up to date.");
    if (memoRefused) parts.push("The notes in that file could not be saved, because the browser refused storage.");
    note(parts.join(" "));
  }

  function buildStream() {
    var stream = byId("stream"), frag = document.createDocumentFragment();
    var BLURB_SHOWN = Object.create(null), LOCK_SHOWN = Object.create(null);
    BLOCKS.forEach(function (b) {
      /* On the pooled page each block gets a group and the question sets nest
         inside it, so the stream still reads the way the term was taught -
         block by block, week by week - instead of interleaving five blocks
         under one heading called "Pre-Clerkship Workbook". One block means no
         wrapper, and the markup is then exactly what it has always been. */
      var host = frag, gaps = [];
      if (TERM) {
        var grp = el("section", "blockgroup");
        grp.dataset.block = b.slug;
        var bh = el("div", "blockbar");
        bh.appendChild(el("p", "block-n",
          "Block " + b.n + " \u00b7 Weeks " + b.weeks));
        bh.appendChild(el("h2", null, b.name));
        grp.appendChild(bh);
        frag.appendChild(grp);
        host = grp;
      }

      FAMILIES.forEach(function (f) {
        var mine = QUESTIONS.filter(function (q) {
          return q.block === b.slug && q.family === f.key;
        });

        /* A set with nothing in it is a coverage gap, and the block page is
           where that is worth a panel of its own. Five blocks times six sets
           would put sixteen of those panels on one page, so here the gap is
           collected into one line at the foot of the block instead. */
        var locked = f.gated && !GATE_OPEN;
        if (locked) window.PORTAL_GATE_LOCKED = true;
        if (TERM && !mine.length && !locked) { gaps.push(f.name); return; }
        /* on the pooled page a locked set prompts once, under the first block */
        if (TERM && locked && LOCK_SHOWN[f.key]) return;
        if (locked) LOCK_SHOWN[f.key] = true;

        var sec = el("section", "family");
        sec.dataset.family = f.key;
        sec.dataset.count = String(mine.length);

        var head = el("div", "fam-head");
        head.appendChild(el("p", "fam-meta",
          locked ? "Western sign-in"
                 : mine.length ? mine.length + " questions" : "nothing transcribed yet"));
        head.appendChild(el(hTag(2), null, f.name));
        /* f.blurb still describes each set in portal.py and is worth keeping
           there, but on the page it is a paragraph of preamble sitting between
           you and the first question, re-read every time you scroll past. The
           count and the name say enough - except for a set whose name gets
           misread (Curriculum Cases were taken for AI-written), which portal.py
           flags with show_blurb. On the pooled page it shows once, not once per
           block. Each set's tip (or blurb) is the hover title in the filter. */
        if (f.show_blurb && f.blurb && !BLURB_SHOWN[f.key]) {
          BLURB_SHOWN[f.key] = true;
          head.appendChild(el("p", "fam-blurb", f.blurb));
        }
        sec.appendChild(head);

        if (locked) {
          var lock = el("div", "fam-empty fam-locked");
          lock.appendChild(el("p", null, f.locked ||
            "These are kept to Western students. Sign in with your @uwo.ca email to see them."));
          var sync = window.PORTAL_SYNC;
          if (sync && sync.openWestern) {
            var ub = el("button", "fam-unlock", "Sign in with Western email");
            ub.type = "button";
            ub.addEventListener("click", function (e) {
              /* the panel shuts on any click outside it, this one included */
              e.stopPropagation();
              sync.openWestern();
            });
            lock.appendChild(ub);
          }
          sec.appendChild(lock);
        } else if (!mine.length) {
          sec.appendChild(el("p", "fam-empty", f.key === "offcurriculum"
            ? "Nothing in this block has been moved off the curriculum yet. A question lands here only when this year's lecture does not teach it, or teaches it differently."
            : "No " + f.name.toLowerCase() + " questions exist for this block yet. When they are written, they appear here."));
        }

        var lastWeek = null, lastLecture = null;
        mine.forEach(function (q) {
          if (q.weekLabel !== lastWeek) {
            lastWeek = q.weekLabel;
            lastLecture = null;
            var wb = el("div", "weekbar");
            wb.appendChild(el(hTag(3), null, q.weekLabel));
            sec.appendChild(wb);
          }
          if (q.lecture !== lastLecture) {
            lastLecture = q.lecture;
            var lb = el("div", "lecbar");
            lb.appendChild(el(hTag(4), null, q.lecture));
            /* lectureMeta is provenance - which deck, which pages, keyed or
               reasoned - and it stays in the bank and in the vault note. It is
               not shown here: on the page it sat between the lecture name and
               the first question as a paragraph of housekeeping, which is not
               what you are there to read. */
            sec.appendChild(lb);
          }
          sec.appendChild(buildQuestion(q));
        });
        HOME.push({ sec: sec, kids: [].slice.call(sec.childNodes) });
        host.appendChild(sec);
      });

      if (gaps.length) {
        host.appendChild(el("p", "fam-gap",
          "Nothing transcribed yet from: " + gaps.join(", ") + "."));
      }
    });

    /* where the cards go when the order is shuffled: one flat list, no
       headings, because there is nothing left for a heading to group */
    var flat = el("div", "shuffled");
    flat.id = "shuffled";
    flat.hidden = true;
    flat.appendChild(el("p", "shuffle-note",
      "Shuffled order. Each card says which week and lecture it came from; pick Shuffled again to deal a new order."));
    frag.appendChild(flat);

    var empty = el("div", "empty", "Nothing matches that filter.");
    empty.id = "empty";
    empty.hidden = true;
    frag.appendChild(empty);
    stream.innerHTML = "";
    stream.appendChild(frag);
  }

  function start(data) {
    QUESTIONS = data;
    QUESTIONS.forEach(function (q) { QMAP[q.qid] = q; markSelectAll(q); });
    load();
    loadMemos();
    readHash();
    buildMasthead();
    buildBar();
    buildInsights();
    buildStream();
    paintStats();
    applyFilters();
    QUESTIONS.forEach(function (q) { paintQuestion(q.qid); });
    initPos();
    landOnLinked();
    /* An edit still inside its pause is saved when the page goes away.
       visibilitychange as well as pagehide: a phone can discard a tab it
       has hidden without ever firing pagehide. */
    window.addEventListener("pagehide", flushMemos);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") flushMemos();
    });
    if (!storeWritable) {
      note("This browser will not let the page use local storage, so answers cannot be saved. Every question still works.");
    }
  }

  /* sync.js has written what another device answered into storage. Read it
     back and repaint only the questions whose record or note changed: a
     question opened with Show answer keeps no record, and repainting it
     would fold it shut under the reader. */
  function adopt() {
    if (!booted || !QUESTIONS.length) return;
    var before = progress;
    progress = Object.create(null);
    load();
    var oldMemos = memos;
    loadMemos();
    var changed = [];
    QUESTIONS.forEach(function (q) {
      var a = before[q.qid], b = progress[q.qid];
      if (!a !== !b || (a && b && (a.lastTs !== b.lastTs || a.flagged !== b.flagged))) changed.push(q.qid);
      if ((oldMemos[q.qid] || "") !== (memos[q.qid] || "")) syncMemoCard(q.qid);
    });
    if (!changed.length) return;
    changed.forEach(paintQuestion);
    if (ANCHOR && !progress[ANCHOR]) { ANCHOR = null; RESUMING = false; paintPos(); }
    paintStats();
    applyFilters();
  }

  window.addEventListener("portal:synced", function (e) {
    if (e.detail && e.detail.prefix !== STORE_PREFIX) return;
    try { adopt(); }
    catch (err) { if (window.console) console.warn("adopt:", err); }
  });

  /* the tab strip calls this the first time Questions is opened; a second call
     is a no-op so switching tabs never refetches or rebuilds the stream */
  var booted = false;

  window.POM2_QUIZ = {
    searchMatches: searchMatches,
    blockForWeek: blockForWeek,
    noteIdFor: noteIdFor,
    reviewParts: reviewParts,
    /* the memo store, for the test script; nothing on a page calls these */
    memo: {
      key: MEMO_KEY, entryOk: memoEntryOk, stamp: memoStamp, merge: memoMerge,
      load: loadMemos, has: hasMemo, text: memoText, write: writeMemo,
      readable: function () { return memoReadable; }
    },
    boot: function () {
      if (booted) return;
      booted = true;
      /* One request per block, in parallel, concatenated in block order -
         which is why the pooled stream reads week 1 to week 20 without
         anything having to sort it. Each question is stamped with the block
         it came from on the way in; that stamp is what the block filter
         reads and what tells save() which store to write. */
      /* A set portal.py marks gated (the Course Modules questions) is not in
         the public JSON at all. sync.js reads it from Firestore for a verified
         Western account and resolves null for everyone else, who then see the
         set's sign-in prompt. It runs alongside the public fetches and never
         holds the page up for long: a slow or failed read leaves it locked. */
      var gatedKeys = FAMILIES.filter(function (f) { return f.gated; })
        .map(function (f) { return f.key; });
      var gate = gatedKeys.length && window.PORTAL_SYNC && window.PORTAL_SYNC.gated;
      var gatedP = !gate ? Promise.resolve(null) : Promise.race([
        gate(BLOCKS.map(function (b) { return b.slug; }))
          .catch(function () { return null; }),
        new Promise(function (r) { setTimeout(function () { r(null); }, 12000); })
      ]);

      Promise.all(BLOCKS.map(function (b) {
        return fetch("data/questions/" + b.slug + ".json" +
              /* build_pages.py stamps the file's content hash here. Without it this
                 one fetch was the only thing on the page with no cache busting, so a
                 browser could keep serving the previous deploy's bank however hard
                 you refreshed. Older pages carry no hash and simply go without. */
              (b.qv ? "?v=" + b.qv : ""))
          .then(function (r) {
            if (!r.ok) throw new Error("HTTP " + r.status);
            return r.json();
          })
          .then(function (rows) {
            rows.forEach(function (q) { q.block = b.slug; });
            return rows;
          });
      }))
        .then(function (lists) {
          return gatedP.then(function (extra) {
            GATE_OPEN = !!extra;
            var seen = Object.create(null);
            lists.forEach(function (rows) { rows.forEach(function (q) { seen[q.qid] = 1; }); });
            return lists.reduce(function (all, rows, i) {
              var b = BLOCKS[i];
              /* only the gated sets' own questions, and never one that would
                 shadow a public qid */
              var more = ((extra && extra[b.slug]) || []).filter(function (q) {
                if (!q || !q.qid || seen[q.qid] || gatedKeys.indexOf(q.family) < 0) return false;
                seen[q.qid] = 1;
                q.block = b.slug;
                return true;
              });
              if (more.length) window.PORTAL_GATE_SHOWN = true;
              return all.concat(rows, more);
            }, []);
          });
        })
        .then(start)
        .catch(function () {
          byId("stream").innerHTML = "";
          var e = el("div", "empty",
            "The question set could not be loaded. If you are opening this file straight from disk, serve the folder over HTTP instead - browsers block local fetches.");
          byId("stream").appendChild(e);
        });
    }
  };
})();
