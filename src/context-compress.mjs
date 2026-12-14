// context-compress — dependency-free extractive context compression for LLM inputs.
// Node 18+ / modern browsers (the library part has no Node-specific APIs).

const STOP = new Set(
  ("the a an and or of to in is are was were for on with as at by it this that from be " +
   "です ます した して する いる ある こと もの ため よう など から まで より について による として")
    .split(/\s+/)
);

const IMPORTANT = [
  "決定", "決めた", "期限", "締切", "担当", "必須", "禁止", "注意", "エラー", "障害",
  "原因", "対策", "予算", "金額", "契約", "承認", "未決", "課題", "次回", "TODO",
  "deadline", "decision", "error", "failed", "must", "required", "budget", "owner",
];

const segmenter =
  typeof Intl !== "undefined" && Intl.Segmenter
    ? new Intl.Segmenter("ja", { granularity: "word" })
    : null;

export function tokenize(text) {
  const s = String(text).toLowerCase();
  let words = [];
  if (segmenter) {
    for (const part of segmenter.segment(s)) {
      if (part.isWordLike) words.push(part.segment);
    }
  } else {
    words = s.match(/[a-z0-9_]+|[ぁ-んァ-ヶ一-龠]{2,}/g) ?? [];
  }
  // Japanese compounds are often segmented too finely / too coarsely depending on
  // runtime, so add character bigrams for CJK runs as a stable matching signal.
  const extra = [];
  for (const w of words) {
    if (/^[ぁ-んァ-ヶ一-龠]{3,}$/.test(w)) {
      for (let i = 0; i < w.length - 1; i++) extra.push(w.slice(i, i + 2));
    }
  }
  return [...words, ...extra].filter((w) => w.length > 1 && !STOP.has(w));
}

/** Split into sentence-like units, keeping headings and bullet lines intact. */
export function splitUnits(text) {
  const units = [];
  for (const rawLine of String(text).replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{1,6}\s/.test(line) || /^[-*・]\s/.test(line) || line.length <= 40 && /[:：]$/.test(line)) {
      units.push(line);
      continue;
    }
    const protectedLine = line.replace(/(\d)\.(?=\d)/g, "$1\u0001"); // keep 1.4.2 / 3.14 intact
    const parts = protectedLine.split(/(?<=[。．.!?！？])\s*/).filter(Boolean)
      .map((p) => p.replace(/\u0001/g, "."));
    units.push(...(parts.length ? parts : [line]));
  }
  return units;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Compress text extractively: original sentences are selected, never rewritten.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {number} [options.budget] Max characters of output (default 1200).
 * @param {number} [options.ratio]  Target output/input ratio (0..1). Overrides budget when smaller.
 * @param {string} [options.query]  User question; sentences matching it are strongly boosted.
 * @param {string[]} [options.keep] Keywords whose sentences are always kept (budget permitting, kept first).
 * @param {number} [options.redundancy] MMR penalty weight 0..1 (default 0.45).
 * @returns {{text:string, selected:Array, stats:object}}
 */
export function compressContext(text, options = {}) {
  const started = Date.now();
  const input = String(text ?? "");
  const units = splitUnits(input);
  if (!units.length) {
    return { text: "", selected: [], stats: { inputChars: input.length, outputChars: 0, units: 0, kept: 0, ratio: 0, ms: 0 } };
  }

  let budget = options.budget ?? 1200;
  if (options.ratio != null) budget = Math.min(budget, Math.max(40, Math.floor(input.length * options.ratio)));
  const redundancy = options.redundancy ?? 0.45;
  const queryWords = new Set(tokenize(options.query ?? ""));
  const keepWords = (options.keep ?? []).map((k) => String(k).toLowerCase()).filter(Boolean);

  const docs = units.map(tokenize);
  const docSets = docs.map((d) => new Set(d));
  const df = new Map();
  for (const set of docSets) for (const w of set) df.set(w, (df.get(w) ?? 0) + 1);

  const scored = units.map((s, i) => {
    const tf = new Map();
    for (const w of docs[i]) tf.set(w, (tf.get(w) ?? 0) + 1);
    let score = 0;
    for (const [w, c] of tf) score += (1 + Math.log(c)) * Math.log(1 + units.length / (1 + df.get(w)));
    score /= Math.sqrt(Math.max(1, docs[i].length));
    score *= 1 + 0.35 / (1 + i);                       // conclusion-first documents
    if (/\d/.test(s)) score *= 1.25;                    // dates, amounts, versions
    if (/^#{1,6}\s/.test(s)) score *= 1.6;              // headings carry structure
    const lower = s.toLowerCase();
    for (const kw of IMPORTANT) if (lower.includes(kw.toLowerCase())) score *= 1.18;
    let queryHits = 0;
    for (const w of queryWords) if (docSets[i].has(w)) queryHits++;
    if (queryWords.size) {
      score *= 1 + 2.2 * (queryHits / queryWords.size);
      // With a question known, off-topic small talk should lose even if its
      // words are rare (the article's lunch-sentence failure).
      const hasSignal = /\d/.test(s) || /^#{1,6}\s/.test(s) ||
        IMPORTANT.some((kw) => lower.includes(kw.toLowerCase()));
      if (!queryHits && !hasSignal) score *= 0.45;
    }
    const mustKeep = keepWords.some((k) => lower.includes(k));
    return { s, i, score, cost: s.length + 1, queryHits, mustKeep };
  });

  const picked = [];
  let used = 0;
  const take = (x) => { picked.push(x); used += x.cost; };

  // 1) Explicit keep-keywords first.
  for (const x of scored.filter((x) => x.mustKeep).sort((a, b) => b.score - a.score)) {
    if (used + x.cost <= budget) take(x);
  }
  // 2) MMR greedy fill: value density minus similarity to what is already picked.
  const rest = scored.filter((x) => !picked.includes(x));
  while (rest.length) {
    let best = null, bestValue = -Infinity;
    for (const x of rest) {
      if (used + x.cost > budget) continue;
      const sim = picked.length ? Math.max(...picked.map((p) => jaccard(docSets[x.i], docSets[p.i]))) : 0;
      const value = (x.score / Math.pow(x.cost, 0.7)) * (1 - redundancy * sim);
      if (value > bestValue) { bestValue = value; best = x; }
    }
    if (!best) break;
    take(best);
    rest.splice(rest.indexOf(best), 1);
  }
  // 3) Tiny budget: still return the single best sentence (truncated) rather than nothing.
  if (!picked.length) {
    const best = [...scored].sort((a, b) => b.score - a.score)[0];
    const truncated = best.s.slice(0, Math.max(0, budget - 1)) + "…";
    return {
      text: truncated,
      selected: [{ index: best.i, text: truncated, score: +best.score.toFixed(3) }],
      stats: { inputChars: input.length, outputChars: truncated.length, units: units.length, kept: 1, ratio: +(truncated.length / Math.max(1, input.length)).toFixed(3), ms: Date.now() - started },
    };
  }

  const ordered = [...picked].sort((a, b) => a.i - b.i);
  const out = ordered.map((x) => x.s).join("\n");
  return {
    text: out,
    selected: ordered.map((x) => ({ index: x.i, text: x.s, score: +x.score.toFixed(3), queryHits: x.queryHits })),
    stats: {
      inputChars: input.length,
      outputChars: out.length,
      units: units.length,
      kept: ordered.length,
      ratio: +(out.length / Math.max(1, input.length)).toFixed(3),
      ms: Date.now() - started,
    },
  };
}

/** Backwards-compatible simple API from the Zenn article. */
export function compress(text, budget = 400) {
  return compressContext(text, { budget }).text.replace(/\n/g, " ");
}
