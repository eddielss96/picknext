// 推薦下一位被點名的人選
//
// 教授的四條規則：
// 1. 同一個 seating session（座位表中左/中/右三個倒三角形區塊之一）不能連續被點兩次
//    → 點完一人後，下一位必須換到不同的 session
// 2. 不能連續點同一性別（下一位性別需與剛剛回答完的人不同）
// 3. 已經被點過的人不能再被點
// 4. 必須在 3 秒內決定 → 由 UI 呈現負責，本模組只需快速算出候選名單

export function flattenSeats(seating) {
  const flat = [];
  for (const session of seating.sessions || []) {
    (session.rows || []).forEach((row, rowIdx) => {
      row.forEach((seat, colIdx) => {
        if (seat && seat.name && seat.name.trim() !== "") {
          flat.push({
            id: seat.id,
            name: seat.name,
            gender: seat.gender || "",
            exclude: !!seat.exclude,
            sessionId: session.id,
            sessionLabel: session.label,
            rowIdx,
            colIdx,
          });
        }
      });
    });
  }
  return flat;
}

// 算出可以點的人。asSeatId 有值時，以「那個人正要點下一位」來算（輪到我）；
// 沒有時以最後一位被點到的人來算。
// 沒有人完全符合規則時依序退讓，並用 note 說明退讓了什麼。
export function getCandidates(seating, callLog, asSeatId = null) {
  const flat = flattenSeats(seating).filter((s) => !s.exclude);
  const calledIds = new Set(callLog.map((c) => c.seatId));
  const rest = flat.filter((s) => !calledIds.has(s.id) && s.id !== asSeatId);

  const lastEntry = callLog[callLog.length - 1];
  const from = asSeatId
    ? flat.find((s) => s.id === asSeatId)
    : lastEntry && (flat.find((s) => s.id === lastEntry.seatId) || lastEntry);
  if (!from) return { list: rest, note: "" };

  const otherSession = rest.filter((s) => s.sessionId !== from.sessionId);
  const differentGender = (s) => s.gender && s.gender !== from.gender;

  const ok = otherSession.filter(differentGender);
  if (ok.length) return { list: ok, note: "" };

  const unknown = otherSession.filter((s) => !s.gender);
  if (unknown.length) return { list: unknown, note: "性別未設定，請自行確認" };
  if (otherSession.length) return { list: otherSession, note: "只剩同性別的人" };

  const sameSession = rest.filter(differentGender);
  return { list: sameSession.length ? sameSession : rest, note: rest.length ? "只剩同一區的人" : "" };
}

// 從候選名單中隨機挑一位，避免每次都選同一種順序、讓學生猜到規律
export function pickRandom(list) {
  return list.length ? list[Math.floor(Math.random() * list.length)] : null;
}
