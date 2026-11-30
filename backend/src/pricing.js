// 估價引擎：純函式，不碰資料庫，方便單元測試與日後移植到其他端。

export const DEFAULT_SETTINGS = Object.freeze({
  min_price: 300,      // 最低收購價（未被拒收時）
  rounding: 100,       // 無條件捨去單位
  range_spread: 0.05,  // 顯示區間幅度（下限 = 估價 × (1 - spread)）
  max_percent: 90,     // 百分比扣價上限
});

export class QuoteError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const floorTo = (n, unit) => Math.floor(n / unit) * unit;

/**
 * @param {object} p
 * @param {{id:number, base_price:number}} p.variant
 * @param {Array<{id:number,key:string,title:string,options:Array<{id:number,label:string,deduct_type:'percent'|'fixed',deduct_value:number,reject:number|boolean,reject_reason?:string}>}>} p.questions  只含啟用中的題目
 * @param {Record<string, number>} p.answers  question key -> option id
 * @param {object} [p.settings]
 */
export function computeQuote({ variant, questions, answers, settings = {} }) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  if (!variant) throw new QuoteError('VARIANT_NOT_FOUND', '找不到此機型容量');
  if (!answers || typeof answers !== 'object') throw new QuoteError('INVALID_ANSWERS', '缺少問卷答案');

  const lines = [];
  const rejections = [];
  let percent = 0;
  let fixed = 0;

  for (const q of questions) {
    const optionId = answers[q.key];
    if (optionId === undefined || optionId === null) {
      throw new QuoteError('MISSING_ANSWER', `請回答：${q.title}`);
    }
    const opt = q.options.find((o) => o.id === Number(optionId));
    if (!opt) throw new QuoteError('INVALID_OPTION', `「${q.title}」的選項無效`);

    if (opt.reject) rejections.push(opt.reject_reason || `${q.title}：${opt.label}，無法收購`);
    if (opt.deduct_type === 'percent') percent += opt.deduct_value;
    else fixed += opt.deduct_value;

    lines.push({
      question: q.key,
      title: q.title,
      option_id: opt.id,
      label: opt.label,
      deduct_type: opt.deduct_type,
      deduct_value: opt.deduct_value,
    });
  }

  const unknown = Object.keys(answers).filter((k) => !questions.some((q) => q.key === k));
  if (unknown.length) throw new QuoteError('UNKNOWN_QUESTION', `未知的題目：${unknown.join(', ')}`);

  const base = variant.base_price;
  const appliedPercent = Math.min(percent, s.max_percent);

  if (rejections.length) {
    return { accepted: false, reasons: rejections, base_price: base, price_low: 0, price_high: 0, percent: appliedPercent, fixed, lines };
  }

  // 先四捨五入到小數 2 位，避免 20000 * (1 - 0.9) = 1999.999… 這類浮點誤差被捨去成少 100 元
  const raw = Math.round((base * (100 - appliedPercent)) / 100 * 100) / 100 - fixed;
  const high = Math.max(s.min_price, floorTo(raw, s.rounding));
  const low = Math.max(s.min_price, floorTo(high * (1 - s.range_spread), s.rounding));

  return { accepted: true, reasons: [], base_price: base, price_low: low, price_high: high, percent: appliedPercent, fixed, lines };
}

/** 批次調價：mode = 'percent' | 'fixed'，value 可正可負。結果捨去到 rounding、且不低於 0。 */
export function adjustPrice(price, mode, value, rounding = DEFAULT_SETTINGS.rounding) {
  const next = mode === 'percent' ? price * (1 + value / 100) : price + value;
  return Math.max(0, Math.round(next / rounding) * rounding);
}
