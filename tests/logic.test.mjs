// 執行：node --test "tests/*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import { getCandidates } from "../js/recommend.js";
import { prepareSeating, findIssues, relinkLog, rankUnseated, syncGenders, finishSeating } from "../js/seating.js";

const seat = (id, name, gender = "", extra = {}) => ({ id, name, gender, ...extra });
const make = (l, m = [], r = []) => ({
  sessions: [
    { id: "left", label: "左側", rows: [l] },
    { id: "middle", label: "中間", rows: [m] },
    { id: "right", label: "右側", rows: [r] },
  ],
});
const ids = (c) => c.list.map((s) => s.id).sort();
const log = (...a) => a.map((s) => ({ seatId: s.id, name: s.name, gender: s.gender, sessionId: "?" }));

test("下一位：不同區、不同性別、沒被點過", () => {
  const a = seat("a", "甲", "男");
  const s = make([a, seat("b", "乙", "女")], [seat("c", "丙", "女"), seat("d", "丁", "男")], [seat("e", "戊", "女"), seat("t", "TA", "", { exclude: true })]);
  assert.deepEqual(ids(getCandidates(s, log(a))), ["c", "e"]);
  assert.deepEqual(ids(getCandidates(s, log(seat("e", "戊", "女"), a))), ["c"]);
});

test("輪到我：以我的座位為準，跟上一位是誰無關，且不會推薦我自己", () => {
  const me = seat("m", "我", "女");
  const last = seat("a", "甲", "男");
  const s = make([last, seat("b", "乙", "男")], [me, seat("d", "丁", "男")], [seat("e", "戊", "男")]);
  assert.deepEqual(ids(getCandidates(s, log(last), "m")), ["b", "e"]);
});

test("還沒人被點時全部都可選", () => {
  assert.equal(getCandidates(make([seat("a", "甲")], [seat("b", "乙")]), []).list.length, 2);
});

test("退讓順序：性別未設 → 同性別 → 同區，並附說明", () => {
  const a = seat("a", "甲", "男");
  let c = getCandidates(make([a], [seat("b", "乙", "")]), log(a));
  assert.deepEqual([ids(c), c.note], [["b"], "性別未設定，請自行確認"]);
  c = getCandidates(make([a, seat("x", "庚", "女")], [seat("b", "乙", "男")]), log(a));
  assert.deepEqual([ids(c), c.note], [["b"], "只剩同性別的人"]);
  c = getCandidates(make([a, seat("x", "庚", "女"), seat("y", "辛", "男")]), log(a));
  assert.deepEqual([ids(c), c.note], [["x"], "只剩同一區的人"]);
});

const roster = [
  { name: "林書妍", gender: "女" },
  { name: "林柏睿", gender: "男" },
  { name: "陳冠宇", gender: "男" },
  { name: "許心妤", gender: "女" },
];

test("套名冊：小錯直接校正；改動兩個字以上要人確認", () => {
  const s = make([seat("a", "陳冠字")], [seat("b", "許小魚")], [seat("c", "林書睿")]);
  prepareSeating(s, roster);
  assert.equal(s.sessions[0].rows[0][0].name, "陳冠宇");
  assert.equal(s.sessions[0].rows[0][0].gender, "男");
  assert.equal(s.sessions[1].rows[0][0].name, "許心妤");
  assert.deepEqual(findIssues(s, roster).map((x) => x.id), ["b", "c"]);
});

test("重複姓名、不在名冊、缺性別都算要確認；排除的座位不算", () => {
  const s = make([seat("a", "林書妍", "女"), seat("b", "林書妍", "女")], [seat("c", "路人甲", "男"), seat("d", "陳冠宇", "")], [seat("t", "TA", "", { exclude: true }), seat("e", "許心妤", "女")]);
  assert.deepEqual(findIssues(s, roster).map((x) => x.id), ["a", "b", "c", "d"]);
  assert.deepEqual(findIssues(make([seat("c", "路人甲", "男")]), []), []);
});

test("候選姓名只列還沒入座的人，最像的排前面", () => {
  assert.deepEqual(rankUnseated(make([seat("a", "林書妍")]), roster, "林柏容").map((r) => r.name), ["林柏睿", "陳冠宇", "許心妤"]);
});

test("換新座位表後，點名記錄跟著人走", () => {
  const s = make([seat("n1", "陳冠宇", "男")], [seat("n2", "許心妤", "女")]);
  const out = relinkLog(s, [{ seatId: "old", name: "許心妤", gender: "女", sessionId: "left", ts: 1 }, { seatId: "gone", name: "離開的人", ts: 2 }]);
  assert.deepEqual([out[0].seatId, out[0].sessionId, out[0].ts], ["n2", "middle", 1]);
  assert.equal(out[1].seatId, "gone");
});

test("修正錯字後，原本的記錄改用新姓名", () => {
  const out = relinkLog(make([seat("a", "陳冠宇", "男")]), [{ seatId: "a", name: "陳冠字", gender: "", sessionId: "left", ts: 1 }]);
  assert.deepEqual([out[0].name, out[0].gender], ["陳冠宇", "男"]);
});

test("儲存名冊時只更新同名者的性別，不改名字", () => {
  const s = make([seat("a", "陳冠宇", "女")], [seat("b", "陳冠字", "")]);
  syncGenders(s, roster);
  assert.equal(s.sessions[0].rows[0][0].gender, "男");
  assert.deepEqual(s.sessions[1].rows[0][0], seat("b", "陳冠字", ""));
});

test("完成編輯：清掉沒填的座位，原本的空位保留", () => {
  const s = make([seat("a", "甲"), null, seat("b", "乙"), seat("x", "")], [seat("g", "", "", { gap: true }), seat("c", "丙")]);
  s.sessions[2].rows = [[], [seat("d", "丁")], []];
  finishSeating(s);
  assert.deepEqual(s.sessions[0].rows[0].map((x) => x && x.id), ["a", null, "b"]);
  assert.deepEqual(s.sessions[1].rows[0].map((x) => x && x.id), [null, "c"]);
  assert.deepEqual(s.sessions[2].rows.map((r) => r.length), [0, 1]);
});
