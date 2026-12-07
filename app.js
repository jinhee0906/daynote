'use strict';

/* ================================================================
 * DAYNOTE - 휴대폰 앱(PWA) 로직
 * 저장 구조 (휴대폰의 localStorage, 키 앞에 "daynote:" 붙음):
 *   "YYYY-MM-DD": { memo: string, tasks: [{ id, text, completed }], updatedAt: number }
 * 동기화(sync.js)가 켜져 있으면 같은 내용을 Firebase에도 저장
 * ================================================================ */


/* ---------------- 저장소 (휴대폰용: localStorage) ---------------- */
const PREFIX = 'daynote:';
const store = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(PREFIX + key)); } catch { return null; }
  },
  set(key, value) { localStorage.setItem(PREFIX + key, JSON.stringify(value)); },
  remove(key) { localStorage.removeItem(PREFIX + key); },
  all() {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PREFIX)) out[k.slice(PREFIX.length)] = store.get(k.slice(PREFIX.length));
    }
    return out;
  },
};

const WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MEMO_SAVE_DELAY = 500; // ms

const $ = (id) => document.getElementById(id);
const el = {
  todayBtn: $('todayBtn'),
  prevDay: $('prevDay'),
  nextDay: $('nextDay'),
  dateDisplay: $('dateDisplay'),
  dateMain: $('dateMain'),
  dateSub: $('dateSub'),
  calendar: $('calendar'),
  calTitle: $('calTitle'),
  calPrev: $('calPrev'),
  calNext: $('calNext'),
  calDays: $('calDays'),
  memo: $('memo'),
  countText: $('countText'),
  progressFill: $('progressFill'),
  taskList: $('taskList'),
  doneList: $('doneList'),
  doneHead: $('doneHead'),
  emptyText: $('emptyText'),
  addForm: $('addForm'),
  newTask: $('newTask'),
  saveStatus: $('saveStatus'),
};

const state = {
  dateKey: toKey(new Date()),      // 현재 보고 있는 날짜
  todayKey: toKey(new Date()),     // 실제 오늘 날짜
  data: { memo: '', tasks: [] },   // 현재 날짜의 데이터
  calMonth: null,                  // 달력에 표시 중인 달 (Date, 1일)
  savedKeys: new Set(),            // 기록이 있는 날짜 목록 (달력 점 표시)
};

let memoTimer = null;
let statusTimer = null;

/* ---------------- 날짜 유틸 ---------------- */
function pad(n) { return String(n).padStart(2, '0'); }
function toKey(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function fromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function addDays(key, n) {
  const d = fromKey(key);
  d.setDate(d.getDate() + n);
  return toKey(d);
}

/* ---------------- 저장소 ---------------- */
function normalize(raw) {
  return {
    memo: typeof raw?.memo === 'string' ? raw.memo : '',
    tasks: Array.isArray(raw?.tasks)
      ? raw.tasks.filter((t) => t && typeof t.text === 'string').map((t) => ({
          id: String(t.id || newId()),
          text: t.text,
          completed: !!t.completed,
        }))
      : [],
  };
}

// 두 기록 합치기: 메모는 다르면 이어 붙이고, 할 일은 같은 id를 건너뜀
function mergeRecords(a, b) {
  const x = normalize(a), y = normalize(b);
  const memo = !x.memo ? y.memo
    : (y.memo && !x.memo.includes(y.memo)) ? `${x.memo}\n${y.memo}` : x.memo;
  const ids = new Set(x.tasks.map((t) => t.id));
  return { memo, tasks: x.tasks.concat(y.tasks.filter((t) => !ids.has(t.id))) };
}

function isEmpty(data) {
  return !data.memo.trim() && data.tasks.length === 0;
}

async function loadDay(key) {
  return normalize(store.get(key));
}

async function saveDay() {
  const key = state.dateKey;
  const data = { memo: state.data.memo, tasks: state.data.tasks, updatedAt: Date.now() };
  setStatus('저장 중…', true);
  try {
    // 빈 날짜도 지운 시각(updatedAt)을 남겨 두어야 다른 기기에서도 지워짐
    store.set(key, data);
    if (isEmpty(data)) state.savedKeys.delete(key);
    else state.savedKeys.add(key);
    window.DaynoteSync?.push(key, data);
    setStatus('저장됨 ✓');
    if (!el.calendar.classList.contains('hidden')) renderCalendar();
  } catch (err) {
    console.error('[DAYNOTE] 저장 실패', err);
    setStatus('저장 실패');
  }
}

async function loadSavedKeys() {
  const all = store.all();
  state.savedKeys = new Set(
    Object.keys(all).filter((k) => DATE_KEY_RE.test(k) && !isEmpty(normalize(all[k])))
  );
}

function setStatus(text, saving = false) {
  el.saveStatus.textContent = text;
  el.saveStatus.classList.toggle('saving', saving);
  clearTimeout(statusTimer);
  if (!saving) statusTimer = setTimeout(() => { el.saveStatus.textContent = '자동 저장'; }, 1500);
}

function newId() {
  return `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/* ---------------- 날짜 이동 ---------------- */
async function goTo(key) {
  await flushMemo();
  state.dateKey = key;
  state.data = await loadDay(key);
  renderAll();
}

async function flushMemo() {
  if (memoTimer) {
    clearTimeout(memoTimer);
    memoTimer = null;
    await saveDay();
  }
}

/* ---------------- 렌더링 ---------------- */
function renderAll() {
  renderDate();
  el.memo.value = state.data.memo;
  renderTasks();
  if (!el.calendar.classList.contains('hidden')) renderCalendar();
}

function renderDate() {
  const d = fromKey(state.dateKey);
  el.dateMain.textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS[d.getDay()]}`;

  const diff = Math.round((fromKey(state.dateKey) - fromKey(state.todayKey)) / 86400000);
  let rel = '';
  if (diff === 0) rel = '오늘';
  else if (diff === -1) rel = '어제';
  else if (diff === 1) rel = '내일';
  else rel = diff < 0 ? `${-diff}일 전` : `${diff}일 후`;

  el.dateSub.textContent = `${d.getFullYear()}년 `;
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = rel;
  if (diff !== 0) badge.style.background = '#b9ae96';
  el.dateSub.appendChild(badge);

  el.todayBtn.classList.toggle('is-today', diff === 0);
}

function renderTasks() {
  const tasks = state.data.tasks;
  const todo = tasks.filter((t) => !t.completed);
  const done = tasks.filter((t) => t.completed);

  el.taskList.replaceChildren(...todo.map(taskItem));
  el.doneList.replaceChildren(...done.map(taskItem));
  el.doneHead.classList.toggle('hidden', done.length === 0);
  el.emptyText.classList.toggle('hidden', tasks.length > 0);

  const pct = tasks.length ? Math.round((done.length / tasks.length) * 100) : 0;
  el.countText.textContent = `${done.length}/${tasks.length} 완료${tasks.length ? ` · ${pct}%` : ''}`;
  el.progressFill.style.width = `${pct}%`;
}

function taskItem(task) {
  const li = document.createElement('li');
  li.className = 'task';
  li.dataset.id = task.id;

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = task.completed;
  cb.setAttribute('aria-label', task.completed ? '완료 취소' : '완료');
  cb.addEventListener('change', () => toggleTask(task.id));

  const text = document.createElement('input');
  text.type = 'text';
  text.className = 'task-text';
  text.value = task.text;
  text.maxLength = 200;
  text.title = '클릭해서 수정';
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') text.blur();
    if (e.key === 'Escape') { text.value = task.text; text.blur(); }
  });
  text.addEventListener('blur', () => editTask(task.id, text.value));

  const del = document.createElement('button');
  del.className = 'del-btn';
  del.type = 'button';
  del.textContent = '×';
  del.title = '삭제';
  del.setAttribute('aria-label', '할 일 삭제');
  del.addEventListener('click', () => deleteTask(task.id));

  li.append(cb, text, del);
  return li;
}

/* ---------------- 체크리스트 동작 ---------------- */
async function addTask(text) {
  const value = text.trim();
  if (!value) return;
  state.data.tasks.push({ id: newId(), text: value, completed: false });
  renderTasks();
  await saveDay();
}

async function toggleTask(id) {
  const t = state.data.tasks.find((x) => x.id === id);
  if (!t) return;
  t.completed = !t.completed;
  renderTasks();
  await saveDay();
}

async function editTask(id, value) {
  const t = state.data.tasks.find((x) => x.id === id);
  if (!t) return;
  const v = value.trim();
  if (!v) { await deleteTask(id); return; } // 내용을 모두 지우면 삭제
  if (v === t.text) return;
  t.text = v;
  await saveDay();
}

async function deleteTask(id) {
  state.data.tasks = state.data.tasks.filter((x) => x.id !== id);
  renderTasks();
  await saveDay();
}

/* ---------------- 달력 ---------------- */
function toggleCalendar() {
  const willOpen = el.calendar.classList.contains('hidden');
  if (willOpen) {
    const d = fromKey(state.dateKey);
    state.calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    renderCalendar();
  }
  el.calendar.classList.toggle('hidden');
}

function renderCalendar() {
  const m = state.calMonth;
  el.calTitle.textContent = `${m.getFullYear()}년 ${m.getMonth() + 1}월`;

  const first = new Date(m.getFullYear(), m.getMonth(), 1);
  const daysInMonth = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const cells = [];

  for (let i = 0; i < first.getDay(); i++) cells.push(document.createElement('span'));

  for (let day = 1; day <= daysInMonth; day++) {
    const key = toKey(new Date(m.getFullYear(), m.getMonth(), day));
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-day';
    btn.textContent = day;
    if (key === state.todayKey) btn.classList.add('today');
    if (key === state.dateKey) btn.classList.add('selected');
    if (state.savedKeys.has(key)) btn.classList.add('has-data');
    btn.addEventListener('click', async () => {
      el.calendar.classList.add('hidden');
      await goTo(key);
    });
    cells.push(btn);
  }
  el.calDays.replaceChildren(...cells);
}

function shiftCalMonth(n) {
  state.calMonth = new Date(state.calMonth.getFullYear(), state.calMonth.getMonth() + n, 1);
  renderCalendar();
}

/* ---------------- 날짜 변경 감지 ---------------- */
// 자정이 지나면 '오늘' 기준을 갱신. 오늘을 보고 있던 경우 새 날짜로 자동 전환.
async function checkDayChange() {
  const now = toKey(new Date());
  if (now === state.todayKey) return;
  const wasViewingToday = state.dateKey === state.todayKey;
  state.todayKey = now;
  if (wasViewingToday) await goTo(now);
  else renderDate();
}

/* ---------------- 이벤트 ---------------- */
el.memo.addEventListener('input', () => {
  state.data.memo = el.memo.value;
  setStatus('입력 중…', true);
  clearTimeout(memoTimer);
  memoTimer = setTimeout(() => { memoTimer = null; saveDay(); }, MEMO_SAVE_DELAY);
});
el.memo.addEventListener('blur', flushMemo);

el.addForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = el.newTask.value;
  if (!v.trim()) { el.newTask.focus(); return; } // 비어 있으면 입력칸으로 이동
  el.newTask.value = '';
  await addTask(v);
  el.newTask.focus();
});

el.prevDay.addEventListener('click', () => goTo(addDays(state.dateKey, -1)));
el.nextDay.addEventListener('click', () => goTo(addDays(state.dateKey, 1)));
el.todayBtn.addEventListener('click', () => goTo(state.todayKey));
el.dateDisplay.addEventListener('click', toggleCalendar);
el.calPrev.addEventListener('click', () => shiftCalMonth(-1));
el.calNext.addEventListener('click', () => shiftCalMonth(1));

// 스와이프: 화면을 좌우로 밀면 날짜 이동 (입력칸, 달력 위는 제외)
let touchX = null, touchY = null;
document.addEventListener('touchstart', (e) => {
  if (e.target.closest('input, textarea, .calendar')) { touchX = null; return; }
  touchX = e.touches[0].clientX; touchY = e.touches[0].clientY;
}, { passive: true });
document.addEventListener('touchend', (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  const dy = e.changedTouches[0].clientY - touchY;
  touchX = null;
  if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    goTo(addDays(state.dateKey, dx > 0 ? -1 : 1));
  }
}, { passive: true });

// 단축키: Alt+← / Alt+→ 날짜 이동 (입력 중이 아닐 때)
document.addEventListener('keydown', (e) => {
  const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if (typing || !e.altKey) return;
  if (e.key === 'ArrowLeft') goTo(addDays(state.dateKey, -1));
  if (e.key === 'ArrowRight') goTo(addDays(state.dateKey, 1));
});

// 다른 탭에서 수정한 내용 동기화
window.addEventListener('storage', (e) => {
  if (!e.key || !e.key.startsWith(PREFIX)) return;
  const key = e.key.slice(PREFIX.length);
  if (!DATE_KEY_RE.test(key)) return;
  if (e.newValue) state.savedKeys.add(key); else state.savedKeys.delete(key);
  if (key !== state.dateKey) return;
  let incoming;
  try { incoming = normalize(JSON.parse(e.newValue)); } catch { incoming = normalize(null); }
  if (JSON.stringify(incoming) === JSON.stringify(state.data)) return;
  const editing = document.activeElement === el.memo ||
    document.activeElement?.classList?.contains('task-text');
  if (editing || memoTimer) return;
  state.data = incoming;
  renderAll();
});

/* ---------------- 백업 / 복원 ---------------- */
$('exportBtn').addEventListener('click', async () => {
  await flushMemo();
  const data = {};
  for (const [k, v] of Object.entries(store.all())) if (DATE_KEY_RE.test(k)) data[k] = v;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `daynote-backup-${state.todayKey}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  setStatus('백업 파일 저장됨 ✓');
});

$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const added = await importRecords(JSON.parse(await file.text()));
    setStatus(`${added}일치 기록 불러옴 ✓`);
  } catch (err) {
    console.error('[DAYNOTE] 복원 실패', err);
    setStatus('올바른 백업 파일이 아니에요');
  }
});

async function importRecords(parsed) {
    const keys = Object.keys(parsed || {}).filter((k) => DATE_KEY_RE.test(k));
    if (!keys.length) throw new Error('no data');
    let added = 0;
    for (const k of keys) {
      const incoming = normalize(parsed[k]);
      if (isEmpty(incoming)) continue;
      const merged = { ...mergeRecords(store.get(k), incoming), updatedAt: Date.now() };
      store.set(k, merged);
      window.DaynoteSync?.push(k, merged);
      added++;
    }
    await loadSavedKeys();
    state.data = await loadDay(state.dateKey);
    renderAll();
    return added;
}

/* ---------------- 크롬 확장에서 열렸을 때: 기존 PC 기록 옮겨 오기 ---------------- */
window.addEventListener('message', async (e) => {
  if (window.parent === window || e.source !== window.parent) return;
  if (!String(e.origin).startsWith('chrome-extension://')) return;
  if (e.data?.type !== 'daynote-import') return;
  let added = 0;
  try { added = await importRecords(e.data.records); } catch { /* 옮길 기록 없음 */ }
  window.parent.postMessage({ type: 'daynote-import-done', added }, e.origin);
  if (added) setStatus(`PC 기록 ${added}일치를 옮겼어요 ✓`);
});

/* ---------------- 다른 기기에서 온 기록 반영 (sync.js가 호출) ---------------- */
window.DaynoteApp = {
  getLocal(key) { return store.get(key); },
  allLocal() {
    const out = {};
    for (const [k, v] of Object.entries(store.all())) if (DATE_KEY_RE.test(k)) out[k] = v;
    return out;
  },
  merge: mergeRecords,
  // remote: { memo, tasks, updatedAt }
  applyRemote(key, remote) {
    if (!DATE_KEY_RE.test(key)) return;
    const local = store.get(key);
    if ((local?.updatedAt || 0) >= (remote.updatedAt || 0)) return;
    const data = { ...normalize(remote), updatedAt: remote.updatedAt };
    store.set(key, data);
    if (isEmpty(data)) state.savedKeys.delete(key); else state.savedKeys.add(key);
    if (key === state.dateKey) {
      const editing = document.activeElement === el.memo ||
        document.activeElement?.classList?.contains('task-text');
      if (!editing && !memoTimer) { state.data = normalize(data); renderAll(); return; }
    }
    if (!el.calendar.classList.contains('hidden')) renderCalendar();
  },
  // 동기화 코드가 바뀌어 다시 합친 뒤 화면 새로고침
  async reload() {
    await loadSavedKeys();
    state.data = await loadDay(state.dateKey);
    renderAll();
  },
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkDayChange();
  else flushMemo();
});
window.addEventListener('pagehide', flushMemo);
setInterval(checkDayChange, 30 * 1000);

/* ---------------- 오프라인 지원 ---------------- */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((err) => console.error('[DAYNOTE]', err));
}

/* ---------------- 시작 ---------------- */
(async function init() {
  await loadSavedKeys();
  await goTo(state.todayKey);
})();
