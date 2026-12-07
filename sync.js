// DAYNOTE 동기화: 같은 "동기화 코드"를 넣은 기기끼리 Firebase Firestore로 기록을 주고받음
// 저장 위치: daynote/{동기화 코드}/days/{YYYY-MM-DD} = { memo, tasks, updatedAt }
const CODE_KEY = 'daynote-sync-code';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0/O, 1/I 제외

const $ = (id) => document.getElementById(id);
const ui = {
  btn: $('syncBtn'), dot: $('syncDot'), panel: $('syncPanel'),
  status: $('syncStatus'), off: $('syncOff'), on: $('syncOn'),
  code: $('syncCode'), newBtn: $('syncNew'), input: $('syncInput'), joinForm: $('syncJoin'),
  copyLink: $('syncCopyLink'), copyCode: $('syncCopyCode'), stop: $('syncStop'), msg: $('syncMsg'),
};

let fb = null;          // Firebase 모듈
let db = null;
let code = null;
let unsubscribe = null;
let state = 'off';      // off | connecting | ok | offline | error

/* ---------- 코드 ---------- */
function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const chars = [...bytes].map((b) => ALPHABET[b % 32]).join('');
  return chars.match(/.{4}/g).join('-');
}
function cleanCode(raw) {
  const chars = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (chars.length !== 24 || [...chars].some((c) => !ALPHABET.includes(c))) return null;
  return chars.match(/.{4}/g).join('-');
}

/* ---------- 화면 ---------- */
const LABEL = { off: '동기화 꺼짐', connecting: '연결 중…', ok: '동기화됨', offline: '오프라인', error: '동기화 오류' };
function setState(s, detail) {
  state = s;
  ui.dot.dataset.state = s;
  ui.btn.title = LABEL[s];
  ui.status.textContent = detail || LABEL[s];
  ui.off.classList.toggle('hidden', !!code);
  ui.on.classList.toggle('hidden', !code);
  ui.code.textContent = code || '';
}
function flash(text) {
  ui.msg.textContent = text;
  setTimeout(() => { if (ui.msg.textContent === text) ui.msg.textContent = ''; }, 2500);
}
async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); flash(done); }
  catch {
    // 클립보드를 쓸 수 없는 환경: 선택해서 직접 복사
    const r = document.createRange(); r.selectNodeContents(ui.code);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    flash('길게 눌러 복사해 주세요');
  }
}

/* ---------- Firebase ---------- */
async function loadFirebase() {
  if (fb) return true;
  const config = window.DAYNOTE_FIREBASE_CONFIG;
  if (!config) { setState('error', 'Firebase 설정이 아직 없어요'); return false; }
  fb = await import('./vendor/firebase.js');
  const app = fb.initializeApp(config);
  db = fb.getFirestore(app);
  if (window.DAYNOTE_FIREBASE_EMULATOR) fb.connectFirestoreEmulator(db, ...window.DAYNOTE_FIREBASE_EMULATOR); // 테스트용
  return true;
}

function dayRef(key) { return fb.doc(db, 'daynote', code, 'days', key); }

function push(key, record) {
  if (!code || !db) return;
  const data = {
    memo: String(record.memo || ''),
    tasks: (record.tasks || []).map((t) => ({ id: String(t.id), text: String(t.text), completed: !!t.completed })),
    updatedAt: Number(record.updatedAt) || Date.now(),
  };
  fb.setDoc(dayRef(key), data).catch((err) => {
    console.error('[DAYNOTE] 동기화 저장 실패', err);
    setState('error', '저장 실패: 규칙이나 설정을 확인해 주세요');
  });
}

async function connect(newCode, { firstJoin = false } = {}) {
  disconnect();
  code = newCode;
  localStorage.setItem(CODE_KEY, code);
  setState('connecting');
  try {
    if (!(await loadFirebase())) return;
  } catch (err) {
    console.error('[DAYNOTE]', err);
    setState(navigator.onLine ? 'error' : 'offline');
    return;
  }
  let first = true;
  unsubscribe = fb.onSnapshot(
    fb.collection(db, 'daynote', code, 'days'),
    { includeMetadataChanges: true },
    (snap) => {
      const remote = {};
      snap.docChanges().forEach((ch) => {
        if (ch.type === 'removed') return;
        if (ch.doc.metadata.hasPendingWrites) return;
        remote[ch.doc.id] = ch.doc.data();
      });
      const App = window.DaynoteApp;
      // 서버와 처음 연결될 때까지 기다렸다가 맞추기 (기기에 남은 캐시만으로는 판단하지 않음)
      if (first && snap.metadata.fromCache) { setState('offline'); return; }
      if (first) {
        first = false;
        const all = {};
        snap.forEach((d) => { all[d.id] = d.data(); });
        reconcile(all, firstJoin);
        firstJoin = false;
        App.reload();
      } else {
        for (const [k, v] of Object.entries(remote)) App.applyRemote(k, v);
      }
      setState(snap.metadata.fromCache ? 'offline' : 'ok');
    },
    (err) => {
      console.error('[DAYNOTE] 동기화 오류', err);
      setState('error', err.code === 'permission-denied'
        ? '접근이 거부됐어요: 보안 규칙을 확인해 주세요' : '동기화 오류');
    }
  );
}

// 처음 연결할 때: 로컬과 서버 기록 맞추기
function reconcile(remoteAll, mergeAll) {
  const App = window.DaynoteApp;
  const localAll = App.allLocal();
  const keys = new Set([...Object.keys(localAll), ...Object.keys(remoteAll)]);
  for (const key of keys) {
    const l = localAll[key], r = remoteAll[key];
    if (!r) { if (l) push(key, { ...l, updatedAt: l.updatedAt || Date.now() }); continue; }
    if (!l) { App.applyRemote(key, r); continue; }
    if (mergeAll || !l.updatedAt) {
      // 처음 합칠 때는 양쪽 내용을 모두 살림
      const merged = { ...App.merge(r, l), updatedAt: Date.now() };
      App.applyRemote(key, merged);
      push(key, merged);
    } else if ((l.updatedAt || 0) > (r.updatedAt || 0)) {
      push(key, l);           // 오프라인 동안 바뀐 내 기록 올리기
    } else {
      App.applyRemote(key, r);
    }
  }
}

function disconnect() {
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
}

/* ---------- 이벤트 ---------- */
ui.btn.addEventListener('click', () => ui.panel.classList.toggle('hidden'));
ui.newBtn.addEventListener('click', () => connect(makeCode(), { firstJoin: true }));
ui.joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const c = cleanCode(ui.input.value);
  if (!c) { flash('코드를 다시 확인해 주세요 (24자리)'); return; }
  ui.input.value = '';
  connect(c, { firstJoin: true });
});
ui.copyCode.addEventListener('click', () => copy(code, '코드를 복사했어요'));
ui.copyLink.addEventListener('click', () => {
  const url = `https://jinhee0906.github.io/daynote/#sync=${code}`;
  copy(url, '링크를 복사했어요. 휴대폰에서 열어 주세요');
});
ui.stop.addEventListener('click', () => {
  disconnect();
  code = null;
  localStorage.removeItem(CODE_KEY);
  setState('off');
  flash('이 기기의 동기화를 껐어요 (기록은 남아 있어요)');
});
window.addEventListener('online', () => { if (code && state !== 'ok') connect(code); });
window.addEventListener('offline', () => { if (code) setState('offline'); });

window.DaynoteSync = { push };

/* ---------- 시작 ---------- */
// 링크(#sync=코드)로 열었으면 그 코드로 연결
function joinFromLink() {
  const c = cleanCode((location.hash.match(/sync=([A-Za-z0-9-]+)/) || [])[1]);
  if (!c) return false;
  history.replaceState(null, '', location.pathname + location.search);
  if (c !== code) connect(c, { firstJoin: c !== localStorage.getItem(CODE_KEY) });
  return true;
}
window.addEventListener('hashchange', joinFromLink);

if (joinFromLink()) {
  // 연결 중
} else if (localStorage.getItem(CODE_KEY)) {
  connect(localStorage.getItem(CODE_KEY));
} else {
  setState('off');
}
