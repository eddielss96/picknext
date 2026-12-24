import { loadState, saveState, exportStateToFile, importStateFromObject, newSeatId, normalizeRoster, normalizeSeating } from "./storage.js";
import { loadTesseract, recognizeSeatingImage } from "./ocr.js";
import { flattenSeats, getCandidates, pickRandom } from "./recommend.js";
import { nameToZhuyinChars } from "./zhuyin.js";
import { parseRosterText, rosterToText } from "./roster.js";
import { prepareSeating, findIssues, rankUnseated, relinkLog, syncGenders, finishSeating } from "./seating.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let state = loadState();
let undoStack = []; // 每次記錄前的 [callLog, picks]，一次「點這位」可能記兩筆，復原時要一起退回
let selectedSeat = null; // 編輯中選到的座位 id
let selectedSession = null; // 編輯中選到的區塊 index
let shownName = null;

const editing = () => !!state.editBackup;
const sessions = () => state.seating.sessions;

// ---------------- 點名 ----------------

const isCalled = (id) => state.callLog.some((c) => c.seatId === id);
const mySeat = () => flattenSeats(state.seating).find((s) => s.name === state.me && !s.exclude);

function currentView() {
  const me = mySeat();
  return state.view === "me" && me && !isCalled(me.id) ? "me" : "next";
}

const candidates = () => getCandidates(state.seating, state.callLog, currentView() === "me" ? mySeat().id : null);

// 建議人選一旦決定就不變，直到按「換一位」或那個人不能點了
function currentPick(cands) {
  const view = currentView();
  let pick = cands.list.find((s) => s.id === state.picks[view]);
  if (!pick) {
    pick = pickRandom(cands.list);
    state.picks[view] = pick ? pick.id : null;
  }
  return pick;
}

function rememberForUndo() {
  undoStack.push(JSON.stringify([state.callLog, state.picks]));
}

function record(...seatIds) {
  rememberForUndo();
  const me = mySeat();
  const flat = flattenSeats(state.seating);
  for (const id of seatIds) {
    const seat = flat.find((s) => s.id === id);
    if (!seat || isCalled(id)) continue;
    // 剛輪到我：原本備好的人選直接延續
    if (me && id === me.id) state.picks.next = state.picks.me;
    state.callLog.push({ seatId: id, name: seat.name, gender: seat.gender, sessionId: seat.sessionId, ts: Date.now() });
  }
  render();
}

function undo() {
  if (undoStack.length) [state.callLog, state.picks] = JSON.parse(undoStack.pop());
  else state.callLog.pop();
  render();
}

function newRound() {
  rememberForUndo();
  state.callLog = [];
  state.picks = {};
  render();
}

function swapPick() {
  const view = currentView();
  state.picks[view] = pickRandom(candidates().list.filter((s) => s.id !== state.picks[view])).id;
  render();
}

// ---------------- 編輯座位 ----------------

const issues = () => findIssues(state.seating, state.roster);

function locate(id) {
  for (const session of sessions()) {
    for (const row of session.rows) {
      const i = row.findIndex((s) => s && s.id === id);
      if (i >= 0) return { row, i, seat: row[i], session };
    }
  }
  return null;
}

function startEdit(newSeating) {
  state.editBackup = JSON.parse(JSON.stringify({ seating: state.seating, callLog: state.callLog }));
  if (newSeating) state.seating = normalizeSeating(newSeating);
  if (!sessions().length) {
    state.seating.sessions = ["左側", "中間", "右側"].map((label) => ({ id: newSeatId(), label, rows: [[]] }));
  }
  select();
}

function endEdit(keep) {
  if (keep) {
    finishSeating(state.seating);
    state.callLog = relinkLog(state.seating, state.callLog);
  } else {
    Object.assign(state, state.editBackup);
  }
  closePhoto();
  state.editBackup = null;
  state.picks = {};
  undoStack = [];
  selectedSeat = selectedSession = null;
  render();
}

function select(seatId = null, sessionIdx = null) {
  const left = selectedSeat && locate(selectedSeat);
  if (left && !left.seat.name && selectedSeat !== seatId) {
    // 沒填就離開：空位還原，新增的格子收掉
    if (left.seat.gap) left.row[left.i] = null;
    else left.row.splice(left.i, 1);
  }
  selectedSeat = seatId;
  selectedSession = sessionIdx;
  render();
}

function confirmSeat() {
  const hit = locate(selectedSeat);
  if (hit) delete hit.seat.check;
  const next = issues().find((s) => s.id !== selectedSeat && s.name);
  select(next ? next.id : null);
}

function setSeatName(seat, name) {
  seat.name = name;
  const known = state.roster.find((r) => r.name === name);
  if (known && known.gender) seat.gender = known.gender;
}

function addSeat(sessionIdx, rowIdx, i) {
  const row = sessions()[sessionIdx].rows[rowIdx];
  const seat = { id: newSeatId(), name: "", gender: "", exclude: false };
  if (i < row.length) seat.gap = true;
  row[i] = seat;
  select(seat.id);
}

// ---------------- 畫面 ----------------

function render() {
  const focusKey = keyOf(document.activeElement);
  const cands = editing() ? { list: [] } : candidates();
  const pick = editing() ? null : currentPick(cands);
  saveState(state);

  $("callCount").textContent = state.callLog.length || "";
  $("btnLog").hidden = $("btnSettings").hidden = editing();
  $("btnCancelEdit").hidden = $("btnFinishEdit").hidden = !editing();
  $("btnViewPhoto").hidden = !editing() || !photoUrl;

  renderMap(cands, pick);
  if (editing()) renderEditPanel();
  else renderPanel(cands, pick);
  if (focusKey) document.querySelector(focusKey)?.focus({ preventScroll: true });
}

// 重畫後把鍵盤焦點放回同一個按鈕
function keyOf(el) {
  if (!el || el === document.body) return null;
  if (el.id) return `#${el.id}`;
  for (const k of ["seat", "add", "session", "view", "gender"]) {
    if (el.dataset?.[k] !== undefined) return `[data-${k}="${CSS.escape(el.dataset[k])}"]`;
  }
  return null;
}

const seatText = (name) => (Array.from(name).length > 4 ? `<span class="long">${esc(name)}</span>` : esc(name));

function renderMap(cands, pick) {
  const map = $("map");
  const edit = editing();
  if (!edit && !flattenSeats(state.seating).length) return renderGhostMap(map);
  map.classList.remove("ghost-map");

  const list = sessions();
  const width = (s) => Math.max(1, ...s.rows.map((r) => r.length + (edit ? 1 : 0)));
  setSize(map, list.map(width), list.map((s) => (edit ? s.rows : s.rows.filter((r) => r.length)).length + (edit ? 1 : 0)), Math.max(1, ...list.map((s) => s.rows.length)));
  const cols = Math.max(...list.map(width));

  const canCall = new Set(cands.list.map((s) => s.id));
  const lastId = state.callLog.at(-1)?.seatId;
  const issueIds = new Set(edit ? issues().map((s) => s.id) : []);

  map.innerHTML = list
    .map((session, si) => {
      const last = session.rows.filter((r) => r.length).at(-1)?.length || 0;
      const label = edit
        ? `<button class="session-label ${si === selectedSession ? "selected" : ""}" data-session="${si}">${esc(session.label || "未命名")}</button>`
        : `<div class="session-label">${esc(session.label)}</div>`;
      const rows = session.rows.map((row, ri) => {
        const cells = row.map((seat, i) => {
          if (!seat) return edit ? addButton(si, ri, i) : `<div class="seat"></div>`;
          return edit ? editSeat(seat, issueIds) : callSeat(seat, { canCall, pick, lastId });
        });
        if (edit) cells.push(addButton(si, ri, row.length));
        return `<div class="row">${cells.join("")}</div>`;
      });
      const top = edit || cols - last < 2;
      return `<div class="session ${top ? "label-top" : ""}" style="--last:${last}">${top ? label : ""}${rows.join("")}${top ? "" : label}</div>`;
    })
    .join("");
}

function setSize(map, widths, rowCounts, deep) {
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  map.style.setProperty("--cols", Math.max(8, ...widths));
  map.style.setProperty("--total", Math.max(18, sum(widths)));
  map.style.setProperty("--rows", Math.max(1, sum(rowCounts)));
  map.style.setProperty("--deep", Math.max(4, deep));
}

function renderGhostMap(map) {
  map.classList.add("ghost-map");
  setSize(map, [6, 6, 6], [4, 4, 4], 4);
  const block = [6, 5, 3, 2].map((n) => `<div class="row">${`<div class="seat"><div></div></div>`.repeat(n)}</div>`).join("");
  map.innerHTML = `<div class="session" aria-hidden="true">${block}</div>`.repeat(3);
}

const addButton = (si, ri, i) =>
  `<div class="seat"><button class="add" data-add="${si},${ri},${i}" aria-label="新增座位">＋</button></div>`;

function editSeat(seat, issueIds) {
  const cls = seat.id === selectedSeat ? "selected" : issueIds.has(seat.id) ? "can" : seat.exclude ? "out" : "";
  return `<div class="seat"><button class="${cls}" data-seat="${esc(seat.id)}">${seatText(seat.name || "？")}</button></div>`;
}

function callSeat(seat, { canCall, pick, lastId }) {
  if (seat.exclude || !seat.name) return `<div class="seat"><div class="out">${seatText(seat.name)}</div></div>`;
  const done = isCalled(seat.id);
  const me = seat.name === state.me;
  const cls = [
    done ? "done" : seat.id === pick?.id ? "pick" : canCall.has(seat.id) ? "can" : "",
    seat.id === lastId ? "last" : "",
    me ? "me" : "",
  ].join(" ");
  const label = seat.name + (me ? "（我）" : "") + (done ? "，已點過" : canCall.has(seat.id) ? "，可以點" : "");
  return `<div class="seat"><button class="${cls}" data-seat="${esc(seat.id)}" ${done ? "disabled" : ""} aria-label="${esc(label)}">${me ? "我" : seatText(seat.name)}</button></div>`;
}

function nameHtml(name) {
  if (!/^[\u3400-\u9fff]{1,6}$/.test(name)) return `<h2 class="plain-name">${esc(name)}</h2>`;
  const zhuyin = nameToZhuyinChars(name);
  return Array.from(name)
    .map((ch, i) => {
      const tone = (zhuyin[i] || "").match(/[ˊˇˋ˙]/)?.[0];
      const symbols = Array.from((zhuyin[i] || "").replace(/[ˊˇˋ˙]/g, ""));
      return `<div class="char"><b>${ch}</b><div class="zhuyin"><span>${symbols.map((s) => `<i>${s}</i>`).join("")}${
        tone ? `<em class="${tone === "˙" ? "light" : ""}">${tone}</em>` : ""
      }</span></div></div>`;
    })
    .join("");
}

function renderPanel(cands, pick) {
  const panel = $("panel");
  if (!flattenSeats(state.seating).some((s) => !s.exclude)) {
    panel.innerHTML = `<div class="edit"><h2>還沒有座位表</h2>
      <button class="btn go" id="btnFirstUpload">上傳照片</button>
      <button class="btn" id="btnSample">套用範例資料</button></div>`;
    shownName = null;
    return;
  }

  const view = currentView();
  const me = mySeat();
  const last = state.callLog.at(-1);
  const top = `<div class="panel-top">${
    me && !isCalled(me.id)
      ? `<div class="seg"><button data-view="me" aria-pressed="${view === "me"}">輪到我</button><button data-view="next" aria-pressed="${view === "next"}">下一位</button></div>`
      : "<span></span>"
  }<button class="undo" id="btnUndo" ${last || undoStack.length ? "" : "disabled"}>復原 ${esc(last ? (last.name === state.me ? "我" : last.name) : "")}</button></div>`;

  if (!pick) {
    panel.innerHTML = `${top}<h2>全班都點過了</h2><button class="btn go" id="btnRestart">開始新一輪</button>`;
    shownName = null;
    return;
  }

  const changed = shownName && shownName !== pick.name;
  if (shownName !== pick.name) $("announce").textContent = `建議點 ${pick.name}`;
  shownName = pick.name;
  panel.innerHTML = `${top}
    <div class="name ${changed ? "pop" : ""}" style="--n:${Array.from(pick.name).length}" role="img" aria-label="${esc(pick.name)}">${nameHtml(pick.name)}</div>
    ${cands.note ? `<p class="note">${cands.note}</p>` : ""}
    <div class="actions"><button id="btnSwap" ${cands.list.length < 2 ? "disabled" : ""}>換一位</button><button class="go" id="btnCall">點這位</button></div>`;
}

function renderEditPanel() {
  const panel = $("panel");
  const open = issues();
  const seat = selectedSeat && locate(selectedSeat)?.seat;
  const session = selectedSession !== null && sessions()[selectedSession];

  if (session) {
    panel.innerHTML = `<div class="edit">
      <input id="sessionName" value="${esc(session.label)}" placeholder="區塊名稱" aria-label="區塊名稱" autocomplete="off" />
      <div class="actions three"><button id="btnDelSession">刪除這區</button><button id="btnAddRow">新增一排</button><button class="go" id="btnSessionOk">好了</button></div></div>`;
  } else if (seat) {
    const more = open.some((s) => s.id !== seat.id && s.name);
    panel.innerHTML = `<div class="edit"><div class="edit-fields">
      <input id="seatName" value="${esc(seat.name)}" placeholder="姓名" aria-label="姓名" autocomplete="off" />
      <div class="seg">${["女", "男"].map((g) => `<button data-gender="${g}" aria-pressed="${seat.gender === g}">${g}</button>`).join("")}</div></div>
      <div class="chips" id="nameChips">${chipsHtml(seat.name)}</div>
      <div class="actions three"><button id="btnDelSeat">移除</button><button id="btnExclude" aria-pressed="${!!seat.exclude}">不點名</button><button class="go" id="btnSeatOk">${more ? "下一個" : "好了"}</button></div></div>`;
  } else {
    panel.innerHTML = `<div class="edit"><h2>${open.length ? `${open.length} 個座位要確認` : "點座位就能修改"}</h2>
      <div class="actions"><button id="btnAddSession">新增一區</button>${
        open.length ? `<button class="go" id="btnReview">開始確認</button>` : `<button class="go" id="btnDone">完成</button>`
      }</div></div>`;
  }
}

const chipsHtml = (name) =>
  rankUnseated(state.seating, state.roster, name)
    .slice(0, 12)
    .map((r) => `<button data-name="${esc(r.name)}">${esc(r.name)}</button>`)
    .join("");

// ---------------- 事件：座位表與面板 ----------------

// 會丟掉資料的按鈕：第一次按改成確認文字，再按一次才執行
function confirmTap(btn, text, action) {
  if (btn.dataset.armed) return action();
  const original = btn.textContent;
  btn.dataset.armed = "1";
  btn.textContent = text;
  setTimeout(() => {
    delete btn.dataset.armed;
    btn.textContent = original;
  }, 4000);
}

$("map").addEventListener("click", (e) => {
  const data = e.target.closest("button")?.dataset;
  if (!data) return;
  if (data.seat) editing() ? select(data.seat) : record(data.seat);
  if (data.session) select(null, Number(data.session));
  if (data.add) {
    addSeat(...data.add.split(",").map(Number));
    if (matchMedia("(pointer: fine)").matches) $("seatName")?.focus();
  }
});

const panelActions = {
  btnUndo: undo,
  btnSwap: swapPick,
  btnRestart: newRound,
  btnCall() {
    const view = currentView();
    view === "me" ? record(mySeat().id, state.picks.me) : record(state.picks.next);
  },
  btnFirstUpload: () => $("imageInput").click(),
  btnSample: loadSample,
  btnReview: () => select(issues()[0].id),
  btnDone: () => endEdit(true),
  btnSeatOk: confirmSeat,
  btnDelSeat() {
    const { row, i, session } = locate(selectedSeat);
    row.splice(i, 1);
    if (!row.length) session.rows.splice(session.rows.indexOf(row), 1);
    selectedSeat = null;
    const next = issues().find((s) => s.name);
    select(next ? next.id : null);
  },
  btnExclude() {
    const { seat } = locate(selectedSeat);
    seat.exclude = !seat.exclude;
    render();
  },
  btnAddSession() {
    sessions().push({ id: newSeatId(), label: `新區塊 ${sessions().length + 1}`, rows: [[]] });
    select(null, sessions().length - 1);
  },
  btnAddRow() {
    sessions()[selectedSession].rows.push([]);
    render();
  },
  btnDelSession(btn) {
    confirmTap(btn, "確定刪除？", () => {
      sessions().splice(selectedSession, 1);
      select();
    });
  },
  btnSessionOk: () => select(),
};

$("panel").addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const { view, gender, name } = btn.dataset;
  if (view) {
    state.view = view;
    render();
  } else if (gender) {
    locate(selectedSeat).seat.gender = gender;
    render();
  } else if (name) {
    setSeatName(locate(selectedSeat).seat, name);
    // 名冊裡有性別就算確認完，直接跳下一個；沒有的話留在原地補性別
    locate(selectedSeat).seat.gender ? confirmSeat() : render();
  } else {
    panelActions[btn.id]?.(btn);
  }
});

$("panel").addEventListener("input", (e) => {
  if (e.target.id === "sessionName") {
    sessions()[selectedSession].label = e.target.value;
    document.querySelector(`[data-session="${selectedSession}"]`).textContent = e.target.value || "未命名";
  }
  if (e.target.id === "seatName") {
    const { seat } = locate(selectedSeat);
    setSeatName(seat, e.target.value.trim());
    // 只更新受影響的部分，不重畫輸入框（注音輸入法組字中重畫會中斷輸入）
    $("nameChips").innerHTML = chipsHtml(seat.name);
    document.querySelectorAll("[data-gender]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.gender === seat.gender));
    document.querySelector(`[data-seat="${CSS.escape(seat.id)}"]`).innerHTML = seatText(seat.name || "？");
  }
  saveState(state);
});

$("panel").addEventListener("keydown", (e) => {
  // isComposing：注音選字時按的 Enter 不算
  if (e.key !== "Enter" || e.isComposing || e.target.tagName !== "INPUT") return;
  e.preventDefault();
  e.target.id === "seatName" ? confirmSeat() : select();
});

$("btnFinishEdit").addEventListener("click", () => endEdit(true));
$("btnCancelEdit").addEventListener("click", (e) => {
  const changed = JSON.stringify(state.seating) !== JSON.stringify(state.editBackup.seating);
  changed ? confirmTap(e.currentTarget, "捨棄變更？", () => endEdit(false)) : endEdit(false);
});

// ---------------- 事件：彈出頁 ----------------

document.querySelectorAll("dialog").forEach((d) =>
  d.addEventListener("click", (e) => {
    if (e.target === d || e.target.closest("[data-close]")) d.close();
  })
);

$("btnLog").addEventListener("click", () => {
  $("callHistory").innerHTML = state.callLog
    .map((c, i) => {
      const time = c.ts ? new Date(c.ts).toLocaleTimeString("zh-TW", { hour12: false, hour: "2-digit", minute: "2-digit" }) : "";
      return `<li><span>${i + 1}</span>${esc(c.name)}<span>${time}</span></li>`;
    })
    .reverse()
    .join("");
  $("btnNewRound").disabled = !state.callLog.length;
  $("dlgLog").showModal();
});

$("btnNewRound").addEventListener("click", () => {
  newRound();
  $("dlgLog").close();
});

$("btnSettings").addEventListener("click", () => {
  renderSettings();
  $("importError").hidden = true;
  $("dlgSettings").showModal();
});

function renderSettings() {
  const names = state.roster.map((r) => r.name);
  // 目前的「我」不在名冊裡也要列出來，不然會悄悄換掉使用者原本的選擇
  if (state.me && !names.includes(state.me)) names.unshift(state.me);
  $("meSelect").innerHTML = `<option value="">未設定</option>` + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
  $("meSelect").value = state.me || "";
  $("rosterInput").value = rosterToText(state.roster);
}

$("meSelect").addEventListener("change", (e) => {
  state.me = e.target.value;
  state.view = "me";
  state.picks = {};
  render();
});

$("btnSaveRoster").addEventListener("click", (e) => {
  state.roster = normalizeRoster(parseRosterText($("rosterInput").value));
  syncGenders(state.seating, state.roster);
  renderSettings();
  render();
  const btn = e.currentTarget;
  btn.textContent = `已儲存 ${state.roster.length} 人`;
  setTimeout(() => (btn.textContent = "儲存名冊"), 2000);
});

$("btnEdit").addEventListener("click", () => {
  $("dlgSettings").close();
  startEdit();
});

$("btnExport").addEventListener("click", () => exportStateToFile(state));
$("btnImport").addEventListener("click", () => $("importInput").click());
$("importInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.seating?.sessions)) throw new Error("缺少座位表");
    state = importStateFromObject(data);
    undoStack = [];
    render();
    $("dlgSettings").close();
  } catch (err) {
    console.warn("匯入失敗", err);
    $("importError").hidden = false;
  }
});

$("btnResetAll").addEventListener("click", (e) =>
  confirmTap(e.currentTarget, "再按一次，清除後無法復原", async () => {
    localStorage.clear();
    state = loadState();
    undoStack = [];
    await ensureDefaultRoster();
    $("dlgSettings").close();
    render();
  })
);

// ---------------- 上傳照片與辨識 ----------------

let photoFile = null;
let photoUrl = null;
const dividers = [...document.querySelectorAll(".divider")];

$("btnUpload").addEventListener("click", () => $("imageInput").click());
$("btnViewPhoto").addEventListener("click", () => showPhoto(false));

$("imageInput").addEventListener("change", (e) => {
  const file = e.target.files[0];
  e.target.value = ""; // 同一張照片可以重選
  if (!file) return;
  closePhoto();
  photoFile = file;
  photoUrl = URL.createObjectURL(file);
  $("photo").src = photoUrl;
  setDivider(0, 33);
  setDivider(1, 67);
  $("photoError").hidden = true;
  $("dlgSettings").close();
  showPhoto(true);
  loadTesseract().catch(() => {}); // 先在背景載入；真的失敗時按「開始辨識」會再試一次並提示
});

$("photo").addEventListener("error", () => {
  if (photoUrl) photoError("這張照片讀不出來，請改用 JPG 或 PNG。");
});

// canRecognize：剛選好照片要辨識；否則只是編輯途中對照著看
function showPhoto(canRecognize) {
  $("photoHint").hidden = $("btnRecognize").hidden = !canRecognize;
  dividers.forEach((d) => (d.hidden = !canRecognize));
  if (!canRecognize) $("photoError").hidden = true;
  $("dlgPhoto").showModal();
}

function closePhoto() {
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoFile = photoUrl = null;
}

function photoError(text) {
  $("photoError").textContent = text;
  $("photoError").hidden = false;
}

function setDivider(i, pct) {
  const v = Math.min(100, Math.max(0, pct));
  dividers[i].style.left = `${v}%`;
  dividers[i].setAttribute("aria-valuenow", Math.round(v));
  dividers[i].dataset.pct = v;
}

dividers.forEach((line, i) => {
  line.addEventListener("pointerdown", (e) => line.setPointerCapture(e.pointerId));
  line.addEventListener("pointermove", (e) => {
    if (!line.hasPointerCapture(e.pointerId)) return;
    const box = $("photoWrap").getBoundingClientRect();
    setDivider(i, ((e.clientX - box.left) / box.width) * 100);
  });
  line.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setDivider(i, Number(line.dataset.pct) + step);
  });
});

const OCR_STATUS = {
  "loading tesseract core": "載入辨識引擎",
  "initializing tesseract": "準備中",
  "loading language traineddata": "載入中文字庫",
  "initializing api": "準備中",
  "recognizing text": "辨識中",
};

$("btnRecognize").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const file = photoFile;
  const progress = (text, ratio) => {
    btn.textContent = text;
    btn.style.setProperty("--progress", `${Math.round(ratio * 100)}%`);
  };
  btn.disabled = true;
  btn.classList.add("busy");
  $("photoError").hidden = true;
  progress("載入辨識引擎", 0);
  try {
    await loadTesseract().catch(() => {
      throw new Error("辨識引擎載入失敗，請確認網路後再按一次。");
    });
    const width = $("photo").naturalWidth;
    const result = await recognizeSeatingImage(file, {
      sessionBoundaries: dividers.map((d) => (Number(d.dataset.pct) / 100) * width),
      onProgress: (m) => progress(OCR_STATUS[m.status] || "處理中", m.progress || 0),
    });
    // 辨識途中關掉視窗或換了照片，就當作不要這次的結果
    if (file !== photoFile || !$("dlgPhoto").open) return;
    if (!result.wordCount) throw new Error("照片裡找不到文字，請換一張更清楚的。");
    $("dlgPhoto").close();
    applyNewSeating(result.sessions);
  } catch (err) {
    console.error(err);
    if (file === photoFile) photoError(/[\u4e00-\u9fff]/.test(err?.message) ? err.message : "辨識失敗，請再試一次。");
  } finally {
    btn.disabled = false;
    btn.classList.remove("busy");
    btn.style.removeProperty("--progress");
    btn.textContent = "開始辨識";
  }
});

function applyNewSeating(newSessions) {
  const seating = { sessions: newSessions };
  prepareSeating(seating, state.roster);
  startEdit(seating);
}

async function loadSample() {
  const res = await fetch("data/sample-seating.json");
  applyNewSeating((await res.json()).sessions);
}

// ---------------- 啟動 ----------------

// 全新瀏覽器自動帶入內建名冊；使用者自己改過就不會再覆蓋
async function ensureDefaultRoster() {
  if (state.roster.length > 0) return;
  try {
    const res = await fetch("data/roster.json");
    state.roster = normalizeRoster(await res.json());
  } catch (e) {
    console.warn("載入內建名冊失敗", e);
  }
}

render();
ensureDefaultRoster().then(render);
