// 座位表編輯用的純邏輯（不碰畫面）：套名冊、找出要確認的座位、讓點名記錄跟著人走
import { findClosestRosterEntry } from "./roster.js";

function eachSeat(seating, fn) {
  for (const session of seating.sessions || []) {
    for (const row of session.rows || []) {
      row.forEach((seat) => seat && fn(seat, session));
    }
  }
}

const charsInCommon = (a, b) => [...b].filter((c, i) => a[i] === c).length;

// 辨識完套用名冊：校正姓名、帶入性別。
// 改動超過一個字的校正有可能猜錯人，標上 check 讓使用者看過
export function prepareSeating(seating, roster) {
  if (!roster.length) return;
  eachSeat(seating, (seat) => {
    if (!seat.name || seat.exclude) return;
    const { entry, distance, ambiguous } = findClosestRosterEntry(seat.name, roster);
    if (!entry || ambiguous) return;
    seat.name = entry.name;
    if (entry.gender) seat.gender = entry.gender;
    if (distance > 1) seat.check = true;
  });
}

// 需要人工確認的座位：沒姓名、沒性別、姓名重複、不在名冊、或自動校正幅度較大
export function findIssues(seating, roster) {
  const seats = [];
  eachSeat(seating, (s) => !s.exclude && seats.push(s));
  const count = new Map();
  seats.forEach((s) => count.set(s.name, (count.get(s.name) || 0) + 1));
  const known = new Set(roster.map((r) => r.name));
  return seats.filter(
    (s) => !s.name || !s.gender || s.check || count.get(s.name) > 1 || (known.size > 0 && !known.has(s.name))
  );
}

export function rankUnseated(seating, roster, name) {
  const seated = new Set();
  eachSeat(seating, (s) => seated.add(s.name));
  return roster
    .filter((r) => !seated.has(r.name))
    .map((r) => ({ r, score: charsInCommon(name || "", r.name) }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.r);
}

// 座位表換新或改過之後，點名記錄先依姓名找回座位；
// 名字找不到但座位還在，代表是修正錯字，記錄改用新姓名
export function relinkLog(seating, callLog) {
  const byName = new Map();
  const byId = new Map();
  eachSeat(seating, (seat, session) => {
    if (seat.exclude) return;
    if (!byName.has(seat.name)) byName.set(seat.name, { seat, session });
    byId.set(seat.id, { seat, session });
  });
  return callLog.map((entry) => {
    const same = byId.get(entry.seatId);
    const hit = same && same.seat.name === entry.name ? same : byName.get(entry.name) || same;
    if (!hit) return entry;
    return { ...entry, seatId: hit.seat.id, name: hit.seat.name, gender: hit.seat.gender || "", sessionId: hit.session.id };
  });
}

export function syncGenders(seating, roster) {
  const gender = new Map(roster.map((r) => [r.name, r.gender]));
  eachSeat(seating, (s) => {
    if (gender.get(s.name)) s.gender = gender.get(s.name);
  });
}

// 完成編輯：沒填姓名的座位還原成空位或移除，尾端空排去掉（前面的空排保留，那是教室裡真的沒座位）
export function finishSeating(seating) {
  for (const session of seating.sessions) {
    session.rows = session.rows.map((row) => {
      const out = row.filter((s) => !s || s.name || s.gap).map((s) => (s && !s.name ? null : s));
      while (out.length && !out[out.length - 1]) out.pop();
      out.forEach((s) => s && (delete s.gap, delete s.check));
      return out;
    });
    while (session.rows.length && !session.rows[session.rows.length - 1].length) session.rows.pop();
  }
}
