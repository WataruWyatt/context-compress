import test from "node:test";
import assert from "node:assert/strict";
import { compress, compressContext, splitUnits } from "../src/context-compress.mjs";

const meeting = [
  "会議では新機能のリリース日を12月20日に決めた。",
  "担当は田中さんで、レビューは金曜までに行う。",
  "昼食は近くの定食屋で食べた。",
  "サーバーの応答時間は平均180msまで改善した。",
  "次回は負荷試験の結果を共有する。",
  "雑談では週末の天気の話になった。",
  "予算は上限300万円で、超過分は来期に回す。",
].join("");

test("keeps dates, owners and budget within a small budget", () => {
  const out = compress(meeting, 90);
  assert.match(out, /12月20日/);
  assert.match(out, /300万円/);
  assert.ok(out.length <= 100);
});

test("query boost beats small talk (the article's failure case)", () => {
  const { text } = compressContext(meeting, { budget: 90, query: "リリース日と担当と期限は？" });
  assert.match(text, /12月20日/);
  assert.doesNotMatch(text, /定食屋/);
});

test("keep keywords are always retained", () => {
  const { text } = compressContext(meeting, { budget: 60, keep: ["定食屋"] });
  assert.match(text, /定食屋/);
});

test("output preserves original order", () => {
  const { selected } = compressContext(meeting, { budget: 500 });
  const idx = selected.map((s) => s.index);
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
});

test("headings and bullets stay as units", () => {
  const units = splitUnits("# 障害報告\n- 原因は接続プール枯渇\n本文です。次の文です。");
  assert.equal(units[0], "# 障害報告");
  assert.equal(units[1], "- 原因は接続プール枯渇");
  assert.equal(units.length, 4);
});

test("ratio and stats", () => {
  const long = meeting.repeat(50);
  const r = compressContext(long, { ratio: 0.1 });
  assert.ok(r.stats.ratio <= 0.12);
  assert.ok(r.stats.kept < r.stats.units);
});

test("empty input and tiny budget do not crash", () => {
  assert.equal(compressContext("").text, "");
  assert.ok(compressContext(meeting, { budget: 10 }).text.length <= 10);
});
