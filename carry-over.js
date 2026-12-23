/**
 * The moved notice on the old MedFriend address (plan Task 29). At the switch-over this
 * folder becomes the whole of a new schulichmed/preclerkship repo, on the same origin as the
 * old MedFriend, so it can read the progress that site saved in this browser.
 * With progress here: offer to bring it to the uwomeds.com account, or download it as files
 * MedFriend's "Restore from a file" reads. Without: forward to uwomeds.com/medfriend.
 */
export const KEY = /^(nsq\.|memo:|reset:|pc-theme$)/;

/** Every MedFriend progress entry in this storage, as raw strings. */
export function collectProgress(storage) {
  const out = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && key.length <= 200 && KEY.test(key)) {
      const value = storage.getItem(key);
      if (value !== null) out[key] = value;
    }
  }
  return out;
}

const BLOCK_KEY = /^(nsq\.(?:[a-z0-9-]+\.)?v\d+\.)([a-z0-9-]+)$/i;
const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

/** One backup file per course, in the format MedFriend's own "Download all my progress"
 *  writes (version 3), so each restores in its own course's question bank. */
export function backupFiles(progress, now = new Date()) {
  const courses = {};
  const course = (prefix) => (courses[prefix] ??= { store: 'nsq', version: 3, exported: now.toISOString(), blocks: {}, memos: { store: prefix, items: {} } });
  for (const [key, raw] of Object.entries(progress)) {
    const block = BLOCK_KEY.exec(key);
    if (block) {
      const value = parse(raw);
      if (value && typeof value === 'object') course(block[1]).blocks[block[2]] = value;
    } else if (key.startsWith('memo:')) {
      const value = parse(raw);
      const memos = value && typeof value === 'object' && value.memos && typeof value.memos === 'object' ? value.memos : {};
      const items = course(key.slice(5)).memos.items;
      for (const [qid, m] of Object.entries(memos)) if (m && typeof m.t === 'string') items[qid] = { t: m.t, ts: m.ts };
    }
  }
  const day = now.toISOString().slice(0, 10);
  return Object.entries(courses).map(([prefix, payload]) => ({
    name: `${prefix.replace(/^nsq\./, '').replace(/\.?v\d+\.$/, '') || 'pom2'}-progress-${day}.json`,
    json: JSON.stringify(payload, null, 1),
  }));
}

function download(file) {
  const url = URL.createObjectURL(new Blob([file.json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function main() {
  const site = window.MEDFRIEND_SITE || 'https://uwomeds.com';
  const target = `${site}/medfriend/`;
  let progress = {};
  try {
    progress = collectProgress(window.localStorage);
  } catch {
    progress = {};
  }
  const has = Object.keys(progress).some((k) => k !== 'pc-theme');
  const forward = document.getElementById('forward');
  const carry = document.getElementById('carry');
  if (!has) {
    forward.hidden = false;
    setTimeout(() => window.location.replace(target), 3000);
    return;
  }
  carry.hidden = false;
  const bring = document.getElementById('bring');
  const status = document.getElementById('status');
  bring.addEventListener('click', async () => {
    bring.disabled = true;
    status.textContent = 'Sending your progress to uwomeds.com…';
    try {
      const res = await fetch(`${site}/api/medfriend/carry-over/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(progress),
        credentials: 'omit',
      });
      const body = res.ok ? await res.json() : null;
      if (!body || typeof body.token !== 'string') throw new Error(String(res.status));
      window.location.assign(`${site}/medfriend-carry-over/?t=${encodeURIComponent(body.token)}`);
    } catch {
      bring.disabled = false;
      status.textContent = 'That did not work. Press Bring my progress to my account to try again. If it still does not work, press Download all my progress below.';
    }
  });
  document.getElementById('save').addEventListener('click', () => backupFiles(progress).forEach(download));
}

if (typeof document !== 'undefined') main();
