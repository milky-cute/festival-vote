// 축제 투표 앱 — 화면 전환, 투표, 결과, 편집
import { createClient } from './vendor/supabase.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const $ = (sel, root = document) => root.querySelector(sel);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5 10 17.5 19 7"/></svg>';

const ERROR_TEXT = {
  already_voted: '이미 투표했어요',
  poll_closed: '마감된 투표예요',
  invalid_option: '선택지를 다시 골라 주세요',
  not_voted: '투표하면 결과를 볼 수 있어요',
  invalid_pin: 'PIN이 맞지 않아요',
};
const GENERIC_ERROR = '연결이 불안정해요. 잠시 후 다시 시도해 주세요';

const state = {
  polls: [],            // { id, title, is_open, created_at }
  options: new Map(),   // poll_id -> [{ id, label }]
  voted: new Set(),     // poll ids this device voted in
  selectedOptionId: null,
  currentPollId: null,
  submitting: false,
};

let sb = null;
let nav = 0; // 화면 전환 순번: 늦게 도착한 응답이 새 화면을 덮지 않게 함

// ---------------------------------------------------------------------
// 기기 ID
// ---------------------------------------------------------------------
function makeUuid() {
  if (globalThis.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// 저장소가 막힌 브라우저(쿠키 전체 차단, 일부 인앱 브라우저)에서도 앱이 멈추지 않게 감싼다.
function storage(kind) {
  try { return window[kind] || null; } catch { return null; }
}
function storeGet(kind, key) {
  try { return storage(kind)?.getItem(key) ?? null; } catch { return null; }
}
function storeSet(kind, key, value) {
  try { storage(kind)?.setItem(key, value); return true; } catch { return false; }
}
function storeRemove(kind, key) {
  try { storage(kind)?.removeItem(key); } catch { /* 무시 */ }
}

let memoryDeviceId = null; // 저장소를 못 쓸 때: 이 페이지를 연 동안만 유지
export function getDeviceId() {
  let id = storeGet('localStorage', 'fv_device_id') || memoryDeviceId;
  if (!id || !UUID_RE.test(id)) {
    id = makeUuid();
    if (!storeSet('localStorage', 'fv_device_id', id)) memoryDeviceId = id;
  }
  return id;
}

// ---------------------------------------------------------------------
// 서버 호출
// ---------------------------------------------------------------------
async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(error.message || 'network');
  return data;
}

function errorText(code) {
  return ERROR_TEXT[code] || GENERIC_ERROR;
}

async function loadData() {
  const [polls, options, voted] = await Promise.all([
    sb.from('polls').select('id,title,is_open,created_at').order('created_at', { ascending: false }),
    // select('*') + JS 정렬: "순서" 칸이 아직 없는 DB(schema.sql 재실행 전)에서도 동작
    sb.from('options').select('*').order('created_at', { ascending: true }),
    sb.rpc('my_voted_polls', { p_device_id: getDeviceId() }),
  ]);
  for (const r of [polls, options, voted]) if (r.error) throw new Error(r.error.message || 'network');
  state.polls = polls.data;
  state.options = new Map();
  const rank = o => (Number.isFinite(o.sort_order) ? o.sort_order : Infinity);
  const sorted = [...options.data].sort((a, b) => rank(a) - rank(b) || String(a.created_at).localeCompare(String(b.created_at)));
  for (const o of sorted) {
    if (!state.options.has(o.poll_id)) state.options.set(o.poll_id, []);
    state.options.get(o.poll_id).push(o);
  }
  state.voted = new Set(voted.data);
}

const optionsOf = id => state.options.get(id) || [];
const pollById = id => state.polls.find(p => p.id === id);
const votablePolls = () => state.polls.filter(p => p.is_open && optionsOf(p.id).length > 0);

// ---------------------------------------------------------------------
// 화면 전환 · 토스트 · 확인창
// ---------------------------------------------------------------------
const VIEW_TAB = {
  'view-vote-list': 'vote', 'view-vote-detail': 'vote',
  'view-results-list': 'results', 'view-results-detail': 'results',
  'view-edit': 'edit', 'view-message': 'vote',
};

function show(viewId, pollId = null) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== viewId;
  for (const t of document.querySelectorAll('[data-tab]')) {
    if (t.dataset.tab === VIEW_TAB[viewId]) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  }
  if (viewId !== 'view-results-detail') stopAutoRefresh();
  const url = new URL(location.href);
  if (pollId) url.searchParams.set('poll', pollId);
  else url.searchParams.delete('poll');
  history.replaceState(null, '', url);
  window.scrollTo(0, 0);
}

function showMessage(text) {
  $('#message-text').textContent = text;
  show('view-message');
}

let toastTimer = null;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
}

let modalResolve = null;
function confirmDialog(text, confirmLabel = '확인') {
  if (modalResolve) modalResolve(false);
  $('#modal-text').textContent = text;
  $('#modal-confirm').textContent = confirmLabel;
  $('#modal').hidden = false;
  $('#modal-confirm').focus();
  return new Promise(resolve => { modalResolve = resolve; });
}
function closeModal(result) {
  if (!modalResolve) return;
  const resolve = modalResolve;
  modalResolve = null;
  $('#modal').hidden = true;
  resolve(result);
}

// ---------------------------------------------------------------------
// 투표 탭
// ---------------------------------------------------------------------
async function goVoteTab() {
  const my = ++nav;
  try {
    await loadData();
  } catch {
    if (my !== nav) return;
    // 첫 화면이면 빈 화면 대신 다시 시도 버튼이 있는 안내를 보여 준다.
    if (!$('#view-loading').hidden) showMessage(GENERIC_ERROR);
    else toast(GENERIC_ERROR);
    return;
  }
  if (my !== nav) return;
  const open = votablePolls();
  if (open.length === 1 && !state.voted.has(open[0].id)) {
    renderVoteDetail(open[0]);
  } else {
    renderVoteList();
  }
}

function renderVoteList() {
  const open = votablePolls();
  const list = $('#poll-cards');
  list.replaceChildren();
  for (const p of open) {
    const voted = state.voted.has(p.id);
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card-btn poll-card' + (voted ? ' is-voted' : '');
    btn.dataset.pollId = p.id;
    const main = document.createElement('span');
    main.className = 'card-main';
    const title = document.createElement('span');
    title.className = 'card-title';
    title.textContent = p.title;
    const sub = document.createElement('span');
    sub.className = 'card-sub';
    sub.textContent = `선택지 ${optionsOf(p.id).length}개`;
    main.append(title, sub);
    const badge = document.createElement('span');
    badge.className = 'card-badge';
    badge.textContent = voted ? '투표 완료 ✓' : '투표하기';
    btn.append(main, badge);
    btn.addEventListener('click', () => (voted ? openResults(p.id) : renderVoteDetail(p)));
    li.append(btn);
    list.append(li);
  }
  $('#vote-list-empty').hidden = open.length > 0;
  show('view-vote-list');
}

function renderVoteDetail(poll) {
  state.currentPollId = poll.id;
  state.selectedOptionId = null;
  $('#vote-detail-title').textContent = poll.title;
  $('#vote-back').hidden = votablePolls().length < 2;
  const list = $('#option-list');
  list.replaceChildren();
  for (const o of optionsOf(poll.id)) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'option-btn';
    btn.dataset.optionId = o.id;
    btn.setAttribute('aria-pressed', 'false');
    const mark = document.createElement('span');
    mark.className = 'opt-mark';
    mark.innerHTML = CHECK_SVG; // 고정 아이콘(사용자 데이터 아님)
    const label = document.createElement('span');
    label.className = 'opt-label';
    label.textContent = o.label;
    btn.append(mark, label);
    btn.addEventListener('click', () => selectOption(o.id));
    li.append(btn);
    list.append(li);
  }
  updateSubmit();
  show('view-vote-detail', poll.id);
}

function selectOption(optionId) {
  state.selectedOptionId = optionId;
  for (const b of document.querySelectorAll('.option-btn')) {
    b.setAttribute('aria-pressed', String(b.dataset.optionId === optionId));
  }
  updateSubmit();
}

function updateSubmit() {
  $('#vote-submit').disabled = !state.selectedOptionId || state.submitting;
}

async function submitVote() {
  const pollId = state.currentPollId;
  const option = optionsOf(pollId).find(o => o.id === state.selectedOptionId);
  if (!option || state.submitting) return;
  const ok = await confirmDialog(`${option.label}에 투표할까요?`, '투표하기');
  if (!ok || state.submitting) return;
  state.submitting = true;
  updateSubmit();
  try {
    await rpc('submit_vote', { p_poll_id: pollId, p_option_id: option.id, p_device_id: getDeviceId() });
    state.voted.add(pollId);
    await openResults(pollId);
  } catch (e) {
    const code = e.message;
    toast(errorText(code));
    if (code === 'already_voted') {
      state.voted.add(pollId);
      await openResults(pollId);
    } else if (code === 'poll_closed') {
      try { await loadData(); } catch { /* 목록은 비어 있어도 됨 */ }
      renderVoteList();
    } else if (code === 'invalid_option') {
      await openPoll(pollId);
    }
  } finally {
    state.submitting = false;
    updateSubmit();
  }
}

// ?poll=<id> 진입 · 카드에서 열기
async function openPoll(pollId) {
  const my = ++nav;
  if (!UUID_RE.test(pollId || '')) return showMessage('투표를 찾을 수 없어요.');
  try {
    await loadData();
  } catch {
    if (my === nav) showMessage(GENERIC_ERROR);
    return;
  }
  if (my !== nav) return;
  const poll = pollById(pollId);
  if (!poll) return showMessage('투표를 찾을 수 없어요.');
  if (state.voted.has(poll.id)) return openResults(poll.id);
  if (!poll.is_open) return showMessage('마감된 투표예요.');
  if (optionsOf(poll.id).length === 0) return showMessage('아직 선택지가 준비되지 않았어요.');
  renderVoteDetail(poll);
}

// ---------------------------------------------------------------------
// 결과 탭
// ---------------------------------------------------------------------
let refreshTimer = null;
function stopAutoRefresh() {
  clearInterval(refreshTimer);
  refreshTimer = null;
}

let resultsPollId = null;

function startAutoRefresh() {
  stopAutoRefresh();
  refreshTimer = setInterval(refreshResults, 10000);
}

async function openResults(pollId) {
  const my = ++nav;
  if (!pollById(pollId)) {
    try { await loadData(); } catch { /* 제목 없이도 결과는 보여 줌 */ }
    if (my !== nav) return;
  }
  const poll = pollById(pollId);
  resultsPollId = pollId;
  $('#results-title').textContent = poll ? poll.title : '';
  $('#results-rows').replaceChildren();
  $('#results-total').textContent = '0';
  $('#results-updated').textContent = '-';
  show('view-results-detail', pollId);
  await refreshResults();
  if (resultsPollId === pollId && !$('#view-results-detail').hidden) startAutoRefresh();
}

async function refreshResults() {
  const pollId = resultsPollId;
  if (!pollId) return;
  let rows;
  try {
    rows = await rpc('get_results', { p_poll_id: pollId, p_device_id: getDeviceId() });
  } catch (e) {
    if (pollId !== resultsPollId || $('#view-results-detail').hidden) return;
    toast(errorText(e.message));
    if (e.message === 'not_voted') {
      stopAutoRefresh();
      state.voted.delete(pollId);
      await openPoll(pollId);
    }
    return;
  }
  if (pollId !== resultsPollId || $('#view-results-detail').hidden) return; // 이미 다른 화면으로 이동함
  renderResults(rows);
}

function renderResults(rows) {
  const list = rows.map((r, i) => ({ ...r, votes: Number(r.votes), order: i }));
  list.sort((x, y) => y.votes - x.votes || x.order - y.order);
  const total = list.reduce((s, r) => s + r.votes, 0);
  const max = list.length ? list[0].votes : 0;
  const ol = $('#results-rows');
  ol.replaceChildren();
  list.forEach((r, i) => {
    const pct = total ? Math.round((r.votes / total) * 100) : 0;
    const isTop = max > 0 && r.votes === max;
    const li = document.createElement('li');
    li.className = 'result-row' + (isTop ? ' is-top' : '');
    li.dataset.optionId = r.option_id;
    const top = document.createElement('div');
    top.className = 'result-top';
    const rank = document.createElement('span');
    rank.className = 'result-rank num';
    rank.textContent = String(i + 1);
    const label = document.createElement('span');
    label.className = 'result-label';
    label.textContent = r.label;
    if (isTop) {
      const badge = document.createElement('span');
      badge.className = 'top-badge';
      badge.textContent = '1위';
      label.append(badge);
    }
    const count = document.createElement('span');
    count.className = 'result-count num';
    count.textContent = `${r.votes}표`;
    const pctEl = document.createElement('span');
    pctEl.className = 'result-pct num';
    pctEl.textContent = `${pct}%`;
    top.append(rank, label, count, pctEl);
    const track = document.createElement('div');
    track.className = 'result-track';
    const bar = document.createElement('div');
    bar.className = 'result-bar';
    bar.style.width = `${pct}%`;
    track.append(bar);
    li.append(top, track);
    ol.append(li);
  });
  $('#results-total').textContent = String(total);
  $('#results-updated').textContent = new Date().toLocaleTimeString('ko-KR', { hour12: false });
}

async function goResultsTab() {
  const my = ++nav;
  try {
    await loadData();
  } catch {
    if (my === nav) toast(GENERIC_ERROR);
    return;
  }
  if (my !== nav) return;
  const voted = state.polls.filter(p => state.voted.has(p.id));
  const list = $('#results-cards');
  list.replaceChildren();
  for (const p of voted) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card-btn results-card';
    btn.dataset.pollId = p.id;
    const main = document.createElement('span');
    main.className = 'card-main';
    const title = document.createElement('span');
    title.className = 'card-title';
    title.textContent = p.title;
    main.append(title);
    const badge = document.createElement('span');
    badge.className = 'card-badge';
    badge.textContent = '결과 보기';
    btn.append(main, badge);
    btn.addEventListener('click', () => openResults(p.id));
    li.append(btn);
    list.append(li);
  }
  $('#results-list-empty').hidden = voted.length > 0;
  show('view-results-list');
}

// ---------------------------------------------------------------------
// 편집 탭
// ---------------------------------------------------------------------
const PIN_KEY = 'fv_admin_pin';
let memoryPin = null;
const getPin = () => storeGet('sessionStorage', PIN_KEY) || memoryPin;
const setPin = pin => { if (!storeSet('sessionStorage', PIN_KEY, pin)) memoryPin = pin; };

function showLogin() {
  storeRemove('sessionStorage', PIN_KEY);
  memoryPin = null;
  $('#edit-panel').hidden = true;
  $('#edit-login').hidden = false;
  $('#pin-input').value = '';
}

async function goEditTab() {
  ++nav;
  show('view-edit');
  if (getPin()) await renderAdmin();
  else showLogin();
}

async function login(e) {
  e.preventDefault();
  const pin = $('#pin-input').value;
  const btn = $('#pin-submit');
  btn.disabled = true;
  try {
    const ok = await rpc('verify_admin_pin', { p_pin: pin });
    if (!ok) return toast(ERROR_TEXT.invalid_pin);
    setPin(pin);
    $('#pin-input').value = '';
    await renderAdmin();
  } catch {
    toast(GENERIC_ERROR);
  } finally {
    btn.disabled = false;
  }
}

// 운영진 RPC: PIN을 붙여 호출. PIN이 틀리면 입력 화면으로 돌아간다.
async function adminRpc(name, args = {}) {
  const pin = getPin();
  if (!pin) {
    showLogin();
    throw new Error('invalid_pin');
  }
  try {
    return await rpc(name, { p_pin: pin, ...args });
  } catch (e) {
    toast(errorText(e.message));
    if (e.message === 'invalid_pin') showLogin();
    throw e;
  }
}

// 실패 시 토스트는 adminRpc가 이미 띄운다.
async function adminAction(fn, doneText, focusPollId = null) {
  try {
    await fn();
  } catch {
    return;
  }
  if (doneText) toast(doneText);
  await renderAdmin(focusPollId);
}

async function renderAdmin(focusPollId = null) {
  let totals;
  try {
    [, totals] = await Promise.all([loadData(), adminRpc('admin_poll_totals')]);
  } catch {
    return;
  }
  const totalOf = new Map(totals.map(t => [t.poll_id, Number(t.total)]));
  $('#edit-login').hidden = true;
  $('#edit-panel').hidden = false;
  const list = $('#admin-polls');
  list.replaceChildren(...state.polls.map(p => adminPanel(p, totalOf.get(p.id) || 0)));
  $('#admin-empty').hidden = state.polls.length > 0;
  if (focusPollId) $(`.admin-poll[data-poll-id="${focusPollId}"] .option-label-input`)?.focus();
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

function adminPanel(poll, total) {
  const titleInput = el('input', { className: 'input poll-title-input', value: poll.title, maxLength: 60, required: true, 'aria-label': '투표 제목' });
  const titleForm = el('form', { className: 'admin-row' }, [
    titleInput,
    el('button', { type: 'submit', className: 'btn btn-ghost poll-title-save', textContent: '저장' }),
  ]);
  titleForm.addEventListener('submit', e => {
    e.preventDefault();
    adminAction(() => adminRpc('admin_update_poll_title', { p_poll_id: poll.id, p_title: titleInput.value }), '저장했어요');
  });

  const toggle = el('input', { type: 'checkbox', className: 'poll-open-toggle', checked: poll.is_open });
  toggle.addEventListener('change', () => {
    const open = toggle.checked;
    adminAction(() => adminRpc('admin_set_poll_open', { p_poll_id: poll.id, p_is_open: open }), open ? '다시 열었어요' : '마감했어요')
      .then(() => { toggle.checked = pollById(poll.id)?.is_open ?? open; });
  });
  const meta = el('div', { className: 'admin-meta' }, [
    el('label', { className: 'toggle' }, [toggle, el('span', { textContent: '투표 열림' })]),
    el('span', { className: 'poll-total num', textContent: `총 ${total}표` }),
  ]);

  const opts = optionsOf(poll.id);
  const options = el('ul', { className: 'admin-options' }, opts.map((o, i) => adminOptionRow(poll, o, i === 0, i === opts.length - 1)));

  const optInput = el('input', { className: 'input option-label-input', maxLength: 40, required: true, placeholder: '선택지 이름 (예: 3학년 2반 카페)', 'aria-label': '새 선택지' });
  const optForm = el('form', { className: 'admin-row' }, [
    optInput,
    el('button', { type: 'submit', className: 'btn btn-primary option-add', textContent: '추가' }),
  ]);
  optForm.addEventListener('submit', e => {
    e.preventDefault();
    adminAction(() => adminRpc('admin_add_option', { p_poll_id: poll.id, p_label: optInput.value }), null, poll.id);
  });

  const url = pollUrl(poll.id);
  const qr = el('button', { type: 'button', className: 'btn btn-ghost poll-qr', textContent: 'QR 다운로드' });
  qr.addEventListener('click', () => downloadQr(poll, url));
  const reset = el('button', { type: 'button', className: 'btn btn-danger poll-reset', textContent: '득표 초기화' });
  reset.addEventListener('click', async () => {
    if (!(await confirmDialog(`"${poll.title}"의 득표를 초기화할까요? 투표한 사람들이 다시 투표할 수 있게 돼요.`, '초기화'))) return;
    adminAction(() => adminRpc('admin_reset_votes', { p_poll_id: poll.id }), '초기화했어요');
  });
  const del = el('button', { type: 'button', className: 'btn btn-danger poll-delete', textContent: '투표 삭제' });
  del.addEventListener('click', async () => {
    if (!(await confirmDialog(`"${poll.title}" 투표를 삭제할까요? 선택지와 표가 모두 사라져요.`, '삭제'))) return;
    adminAction(() => adminRpc('admin_delete_poll', { p_poll_id: poll.id }), '투표를 삭제했어요');
  });

  return el('li', { className: 'admin-poll', dataset: { pollId: poll.id } }, [
    titleForm, meta, options, optForm,
    el('div', { className: 'admin-actions' }, [qr, reset, del]),
    el('span', { className: 'poll-qr-url', textContent: url }),
  ]);
}

// 선택지 한 줄: [▲][▼][✏️][×]. ✏️를 누르면 그 줄이 입력칸 + 저장/취소로 바뀐다.
function adminOptionRow(poll, o, isFirst, isLast) {
  const li = el('li', { className: 'admin-option', dataset: { optionId: o.id } });
  const iconBtn = (cls, text, label, disabled = false) =>
    el('button', { type: 'button', className: `icon-btn ${cls}`, textContent: text, 'aria-label': `${o.label} ${label}`, disabled });

  const showView = () => {
    const up = iconBtn('icon-move option-up', '▲', '위로', isFirst);
    const down = iconBtn('icon-move option-down', '▼', '아래로', isLast);
    const edit = iconBtn('icon-move option-edit', '✏️', '이름 수정');
    const del = iconBtn('option-delete', '×', '삭제');
    const move = dir => adminAction(() => adminRpc('admin_move_option', { p_option_id: o.id, p_direction: dir }), '순서를 바꿨어요', null);
    up.addEventListener('click', () => move(-1));
    down.addEventListener('click', () => move(1));
    edit.addEventListener('click', showEdit);
    del.addEventListener('click', async () => {
      if (!(await confirmDialog(`"${o.label}" 선택지를 삭제할까요? 이 선택지의 표도 함께 사라져요.`, '삭제'))) return;
      adminAction(() => adminRpc('admin_delete_option', { p_option_id: o.id }), '선택지를 삭제했어요');
    });
    li.replaceChildren(el('span', { className: 'option-label', textContent: o.label }), up, down, edit, del);
  };

  const showEdit = () => {
    const input = el('input', { className: 'input option-edit-input', value: o.label, maxLength: 40, required: true, 'aria-label': `${o.label} 새 이름` });
    const save = el('button', { type: 'submit', className: 'btn btn-primary option-edit-save', textContent: '저장' });
    const cancel = el('button', { type: 'button', className: 'btn btn-ghost option-edit-cancel', textContent: '취소' });
    const form = el('form', { className: 'option-edit-form' }, [input, save, cancel]);
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (!input.value.trim()) { toast('이름을 입력해 주세요'); input.focus(); return; }
      if (input.value.trim() === o.label) return showView();
      adminAction(() => adminRpc('admin_update_option_label', { p_option_id: o.id, p_label: input.value }), '이름을 고쳤어요');
    });
    cancel.addEventListener('click', showView);
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); showView(); }
    });
    li.replaceChildren(form);
    input.focus();
    input.select();
  };

  showView();
  return li;
}

function pollUrl(pollId) {
  return `${location.origin}${location.pathname}?poll=${pollId}`;
}

async function downloadQr(poll, url) {
  try {
    const { default: QRCode } = await import('./vendor/qrcode.js');
    const dataUrl = await QRCode.toDataURL(url, { width: 512, margin: 2 });
    const blob = await (await fetch(dataUrl)).blob();
    const href = URL.createObjectURL(blob);
    const a = el('a', { href, download: `qr-${poll.title.replace(/[\\/:*?"<>|]/g, '')}.png` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  } catch {
    toast('QR 이미지를 만들지 못했어요. 다시 시도해 주세요');
  }
}

async function createPoll(e) {
  e.preventDefault();
  const input = $('#new-poll-title');
  let id;
  await adminAction(async () => {
    id = await adminRpc('admin_create_poll', { p_title: input.value });
    input.value = '';
  }, '투표를 만들었어요', null);
  if (id) $(`.admin-poll[data-poll-id="${id}"] .option-label-input`)?.focus();
}

// ---------------------------------------------------------------------
// 시작
// ---------------------------------------------------------------------
function bindEvents() {
  for (const t of document.querySelectorAll('[data-tab]')) {
    t.addEventListener('click', () => {
      const tab = t.dataset.tab;
      if (tab === 'vote') goVoteTab();
      else if (tab === 'results') goResultsTab();
      else goEditTab();
    });
  }
  document.addEventListener('click', e => {
    const g = e.target.closest('[data-goto="vote"]');
    if (g) goVoteTab();
  });
  $('#vote-back').addEventListener('click', renderVoteList);
  $('#vote-submit').addEventListener('click', submitVote);
  $('#results-refresh').addEventListener('click', refreshResults);
  $('#pin-form').addEventListener('submit', login);
  $('#new-poll-form').addEventListener('submit', createPoll);
  $('#admin-logout').addEventListener('click', showLogin);
  $('#modal-confirm').addEventListener('click', () => closeModal(true));
  $('#modal-cancel').addEventListener('click', () => closeModal(false));
  $('[data-modal-cancel]').addEventListener('click', () => closeModal(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(false); });
}

function isPlaceholderConfig() {
  return !SUPABASE_URL || !SUPABASE_ANON_KEY || SUPABASE_URL.includes('YOUR-PROJECT') || SUPABASE_ANON_KEY.includes('YOUR-ANON-KEY');
}

async function init() {
  getDeviceId();
  bindEvents();
  if (isPlaceholderConfig()) {
    showMessage('아직 설정이 끝나지 않았어요. config.js에 Supabase 주소와 anon key를 넣어 주세요.');
    return;
  }
  sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const pollParam = new URL(location.href).searchParams.get('poll');
  if (pollParam !== null) await openPoll(pollParam);
  else await goVoteTab();
}

init().catch(() => showMessage(GENERIC_ERROR));
