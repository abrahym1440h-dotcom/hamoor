// ═══════════════════════════════════════════════════════════════════════
//  prices.js — محرك بحث الأسعار (مستقل عن توليد المشاريع)
//  يأخذ أسماء بنود ويبحث عن سعرها، ثم يستخرج الأسعار من نصوص النتائج بقواعد نصية.
//  لا يغيّر أي رقم في الخطة: يضيف «أدلة أسعار» (أدنى/وسيط/أعلى مع الروابط) ليقارنها المستخدم.
// ═══════════════════════════════════════════════════════════════════════
import { priceObservationsFor, summarizeObservations } from "./sources.js";

export function buildPriceQueries(name, kind = "equipment", city = "") {
  const n = String(name || "").trim().slice(0, 80);
  if (!n) return [];
  if (kind === "rent") return [`إيجار ${n} ${city || "السعودية"} ريال شهرياً`];
  if (kind === "materials") return [`سعر ${n} بالجملة السعودية ريال`];
  return [`سعر ${n} السعودية ريال`, `${n} للبيع السعودية سعر`];
}

const HINT = { equipment: "B", materials: "D", rent: "C" };

// items: [{ name, kind }] ، searchOne من research.js ، isOver() لوقف العمل عند ضيق الوقت
export async function researchItemPrices(items, { searchOne, city = "", maxQueries = 6, isOver = () => false } = {}) {
  const jobs = [];
  for (const it of items) for (const q of buildPriceQueries(it.name, it.kind, city).slice(0, 1)) jobs.push({ it, q });
  const picked = jobs.slice(0, maxQueries);
  const done = await Promise.all(picked.map(async j => {
    if (isOver()) return { j, results: [], skipped: true };
    const r = await searchOne(j.q, { engine: "any", ms: 7000 });
    return { j, results: r.results || [], failed: !!r.failed };
  }));
  const today = new Date().toISOString().slice(0, 10);
  const out = [];
  let k = 0;
  for (const d of done) {
    const pool = (d.results || []).filter(r => r.url && r.text).map(r => ({ i: ++k, title: r.title, url: r.url, text: r.text, retrieved: today, published: r.published || null }));
    const obs = priceObservationsFor(d.j.it.name, pool, { hintKind: HINT[d.j.it.kind] || "B" });
    out.push({ name: d.j.it.name, query: d.j.q, searched: !d.skipped && !d.failed, observations: obs.slice(0, 6), summary: summarizeObservations(obs) });
  }
  return out;
}
