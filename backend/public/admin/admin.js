// 管理後台 SPA（無框架）。所有動態字串都經 esc() 處理以防 XSS。
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => 'NT$' + Number(n).toLocaleString('zh-TW');
const gb = (n) => (n >= 1024 ? `${n / 1024}TB` : `${n}GB`);
const store = {
  get: () => { try { return sessionStorage.getItem('token'); } catch { return null; } },
  set: (t) => { try { t ? sessionStorage.setItem('token', t) : sessionStorage.removeItem('token'); } catch { /* ignore */ } },
};
let token = store.get();
let me = null;

function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.className = ''; }, 2600);
}

async function api(method, path, body, { csv = false } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = csv ? 'text/csv' : 'application/json';
  const res = await fetch(`/api/admin${path}`, { method, headers, body: body === undefined ? undefined : csv ? body : JSON.stringify(body) });
  if (res.status === 401 && path !== '/login') { store.set(null); token = null; showLogin(); throw new Error('請重新登入'); }
  if (res.status === 204) return null;
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) { const e = new Error(data?.error?.message || `錯誤 ${res.status}`); e.data = data; throw e; }
  return data;
}
const run = async (fn) => { try { return await fn(); } catch (e) { toast(e.message, true); return undefined; } };

// ---------------- 登入 ----------------
function showLogin() { $('#app-view').hidden = true; $('#login-view').hidden = false; }
$('#login-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  $('#login-error').textContent = '';
  try {
    const r = await api('POST', '/login', { username: f.get('username'), password: f.get('password') });
    token = r.token; store.set(token); me = r.user;
    boot();
  } catch (e) { $('#login-error').textContent = e.message; }
});
$('#logout').addEventListener('click', async () => { await run(() => api('POST', '/logout')); store.set(null); token = null; showLogin(); });

async function boot() {
  if (!token) return showLogin();
  try { me = (await api('GET', '/me')).user; } catch { return; }
  $('#me-name').textContent = me.username;
  $('#login-view').hidden = true; $('#app-view').hidden = false;
  route();
}
window.addEventListener('hashchange', () => token && route());

const views = {};
function route() {
  const tab = (location.hash || '#dashboard').slice(1);
  $$('.sidebar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  const main = $('#main');
  main.innerHTML = '<p class="muted">載入中…</p>';
  (views[tab] || views.dashboard)(main).catch((e) => { main.innerHTML = `<p class="error">${esc(e.message)}</p>`; });
}

// ---------------- 總覽 ----------------
views.dashboard = async (el) => {
  const s = await api('GET', '/stats');
  el.innerHTML = `<h1>總覽</h1>
    <div class="grid">
      ${[['上架機型', s.models], ['容量／價格數', s.variants], ['今日估價', s.quotes_today], ['近 7 日估價', s.quotes_7d], ['待聯繫預約', s.leads_new]]
        .map(([k, v]) => `<div class="card"><div class="muted">${k}</div><div class="stat" data-stat="${esc(k)}">${v}</div></div>`).join('')}
    </div>
    <div class="card"><h2>近 30 天熱門查價機型</h2>
      ${s.top_models.length ? `<table><tr><th>機型</th><th>次數</th></tr>${s.top_models.map((m) => `<tr><td>${esc(m.name)}</td><td>${m.c}</td></tr>`).join('')}</table>` : '<p class="muted">尚無資料</p>'}
    </div>`;
};

// ---------------- 機型與價格 ----------------
views.prices = async (el) => {
  const { models } = await api('GET', '/models');
  const series = [...new Set(models.map((m) => m.series))];
  el.innerHTML = `<h1>機型與價格</h1>
    <p class="muted">價格為「完美機」收購上限，實際估價 = 此價格 − 機況扣價。修改後按「儲存變更」。</p>
    <div class="row">
      <label>篩選系列 <select id="f-series"><option value="">全部</option>${series.map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>
      <label>搜尋 <input id="f-q" placeholder="輸入機型"></label>
      <button id="add-model-btn">＋ 新增機型</button>
    </div>
    <form id="add-model" class="card" hidden>
      <h2>新增機型</h2>
      <div class="row">
        <label>機型名稱 <input name="name" required placeholder="iPhone 18 Pro"></label>
        <label>系列 <input name="series" required placeholder="iPhone 18" list="series-list"></label>
        <datalist id="series-list">${series.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
        <label>年份 <input name="release_year" type="number" required value="${new Date().getFullYear()}"></label>
      </div>
      <label>容量與價格（每行一組：容量GB,價格）<textarea name="variants" rows="4" placeholder="256,38000&#10;512,42000"></textarea></label>
      <div class="row" style="margin-top:10px"><button class="primary" type="submit">建立</button><button type="button" id="cancel-add">取消</button></div>
    </form>
    <div class="card"><table id="price-table">
      <thead><tr><th>機型／容量</th><th>收購上限</th><th>狀態</th><th>最後更新</th><th></th></tr></thead>
      <tbody>${models.map((m) => `
        <tr class="model-head ${m.active ? '' : 'inactive'}" data-series="${esc(m.series)}" data-name="${esc(m.name.toLowerCase())}">
          <td>${esc(m.name)} <span class="muted">· ${esc(m.series)} · ${m.release_year}</span></td><td></td>
          <td>${m.active ? '<span class="badge ok">上架</span>' : '<span class="badge">下架</span>'}</td><td></td>
          <td><button data-toggle-model="${m.id}" data-active="${m.active}">${m.active ? '下架機型' : '上架機型'}</button>
              <button data-add-variant="${m.id}">＋容量</button></td>
        </tr>
        ${m.variants.map((v) => `
        <tr class="${v.active ? '' : 'inactive'}" data-series="${esc(m.series)}" data-name="${esc(m.name.toLowerCase())}">
          <td style="padding-left:28px">${gb(v.storage_gb)}</td>
          <td><input class="price" type="number" min="0" step="100" data-variant="${v.id}" data-orig="${v.base_price}" value="${v.base_price}" aria-label="${esc(m.name)} ${gb(v.storage_gb)} 價格"></td>
          <td>${v.active ? '<span class="badge ok">上架</span>' : '<span class="badge">下架</span>'}</td>
          <td class="muted">${esc(v.updated_at)}</td>
          <td><button data-toggle-variant="${v.id}" data-active="${v.active}">${v.active ? '下架' : '上架'}</button></td>
        </tr>`).join('')}`).join('')}
      </tbody></table></div>
    <div class="sticky-actions"><button class="primary" id="save-prices" disabled>儲存變更</button><span id="dirty-count" class="muted"></span></div>`;

  const filter = () => {
    const s = $('#f-series').value; const q = $('#f-q').value.trim().toLowerCase();
    $$('#price-table tbody tr').forEach((tr) => { tr.hidden = (s && tr.dataset.series !== s) || (q && !tr.dataset.name.includes(q)); });
  };
  $('#f-series').onchange = filter; $('#f-q').oninput = filter;

  const dirty = () => $$('input.price').filter((i) => Number(i.value) !== Number(i.dataset.orig));
  el.addEventListener('input', (e) => {
    if (!e.target.matches('input.price')) return;
    e.target.classList.toggle('dirty', Number(e.target.value) !== Number(e.target.dataset.orig));
    const n = dirty().length;
    $('#save-prices').disabled = !n; $('#dirty-count').textContent = n ? `${n} 筆未儲存` : '';
  });
  $('#save-prices').onclick = async () => {
    const list = dirty();
    for (const i of list) {
      const v = Number(i.value);
      if (!Number.isInteger(v) || v < 0) return toast('價格需為 0 以上整數', true);
    }
    const ok = await run(async () => { for (const i of list) await api('PATCH', `/variants/${i.dataset.variant}`, { base_price: Number(i.value) }); return true; });
    if (ok) { toast(`已儲存 ${list.length} 筆價格`); route(); }
  };

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.toggleVariant) { await run(() => api('PATCH', `/variants/${b.dataset.toggleVariant}`, { active: b.dataset.active !== '1' })); route(); }
    if (b.dataset.toggleModel) { await run(() => api('PATCH', `/models/${b.dataset.toggleModel}`, { active: b.dataset.active !== '1' })); route(); }
    if (b.dataset.addVariant) {
      const input = prompt('輸入「容量GB,價格」，例如 256,30000'); if (!input) return;
      const [storage, price] = input.split(/[,，]/).map((x) => Number(x.trim()));
      if (await run(() => api('POST', `/models/${b.dataset.addVariant}/variants`, { storage_gb: storage, base_price: price }))) { toast('已新增容量'); route(); }
    }
  });
  $('#add-model-btn').onclick = () => { $('#add-model').hidden = false; };
  $('#cancel-add').onclick = () => { $('#add-model').hidden = true; };
  $('#add-model').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const variants = String(f.get('variants')).split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [s, p] = l.split(/[,，\s]+/).map(Number); return { storage_gb: s, base_price: p };
    });
    const r = await run(() => api('POST', '/models', { name: f.get('name').trim(), series: f.get('series').trim(), release_year: Number(f.get('release_year')), variants }));
    if (r) { toast(`已新增 ${r.model.name}`); route(); }
  };
};

// ---------------- 批次調價 ----------------
views.bulk = async (el) => {
  const { models } = await api('GET', '/models');
  const series = [...new Set(models.map((m) => m.series))];
  el.innerHTML = `<h1>批次調價</h1>
    <div class="card">
      <p class="muted">新機發表或行情變動時，一次調整整個系列或全部機型。先「預覽」確認後再「套用」。</p>
      <div class="row">
        <label>範圍 <select id="b-series"><option value="">全部機型</option>${series.map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>
        <label>方式 <select id="b-mode"><option value="percent">百分比 %</option><option value="fixed">固定金額 NT$</option></select></label>
        <label>調整值（負數為降價）<input id="b-value" type="number" value="-5"></label>
        <button id="b-preview">預覽</button>
        <button id="b-apply" class="primary" disabled>套用</button>
      </div>
    </div>
    <div id="b-result"></div>`;
  const body = (dry) => ({ series: $('#b-series').value || undefined, mode: $('#b-mode').value, value: Number($('#b-value').value), dry_run: dry });
  const render = (r, applied) => {
    $('#b-result').innerHTML = `<div class="card"><h2>${applied ? '已套用' : '預覽'}：${r.count} 筆價格${applied ? '已更新' : '將變更'}</h2>
      <table><tr><th>機型</th><th>容量</th><th>原價</th><th>新價</th><th>差額</th></tr>
      ${r.changes.map((c) => `<tr><td>${esc(c.model)}</td><td>${gb(c.storage_gb)}</td><td>${money(c.before)}</td><td><b>${money(c.after)}</b></td>
        <td class="${c.after > c.before ? 'up' : 'down'}">${c.after > c.before ? '+' : ''}${(c.after - c.before).toLocaleString()}</td></tr>`).join('')}</table></div>`;
  };
  $('#b-preview').onclick = async () => { const r = await run(() => api('POST', '/prices/bulk-adjust', body(true))); if (r) { render(r, false); $('#b-apply').disabled = !r.count; } };
  ['#b-series', '#b-mode', '#b-value'].forEach((s) => { $(s).oninput = () => { $('#b-apply').disabled = true; }; });
  $('#b-apply').onclick = async () => {
    if (!confirm('確定套用批次調價？')) return;
    const r = await run(() => api('POST', '/prices/bulk-adjust', body(false)));
    if (r) { render(r, true); $('#b-apply').disabled = true; toast(`已更新 ${r.count} 筆價格`); }
  };
};

// ---------------- CSV ----------------
views.csv = async (el) => {
  el.innerHTML = `<h1>CSV 匯入／匯出</h1>
    <div class="card"><h2>1. 匯出目前價格</h2><p class="muted">可用 Excel 開啟修改 base_price（價格）或 active（1 上架／0 下架）欄位，請勿改 variant_id。</p>
      <button id="csv-export">下載 prices.csv</button></div>
    <div class="card"><h2>2. 匯入修改後的 CSV</h2>
      <div class="row"><input type="file" id="csv-file" accept=".csv,text/csv"><button id="csv-preview">預覽變更</button><button id="csv-apply" class="primary" disabled>確認匯入</button></div>
      <div id="csv-result"></div></div>`;
  $('#csv-export').onclick = async () => {
    const text = await run(() => api('GET', '/prices/export.csv')); if (text === undefined) return;
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: `prices-${new Date().toISOString().slice(0, 10)}.csv` });
    a.click(); URL.revokeObjectURL(a.href);
  };
  let content = null;
  const send = async (dry) => {
    const f = $('#csv-file').files[0]; if (!f) return toast('請先選擇檔案', true);
    content = await f.text();
    try {
      const r = await api('POST', `/prices/import${dry ? '?dry_run=1' : ''}`, content, { csv: true });
      $('#csv-result').innerHTML = `<p><b>${dry ? '預覽' : '已匯入'}</b>：共 ${r.rows} 列，${r.count} 筆${dry ? '將變更' : '已更新'}</p>
        <table><tr><th>機型</th><th>容量</th><th>原價</th><th>新價</th></tr>${r.changes.map((c) => `<tr><td>${esc(c.model)}</td><td>${gb(c.storage_gb)}</td><td>${money(c.before)}</td><td><b>${money(c.after)}</b>${c.active ? '' : ' <span class="badge">下架</span>'}</td></tr>`).join('')}</table>`;
      $('#csv-apply').disabled = !dry || !r.count;
      if (!dry) toast(`已匯入 ${r.count} 筆`);
    } catch (e) {
      $('#csv-apply').disabled = true;
      $('#csv-result').innerHTML = `<p class="error">${esc(e.message)}</p>${(e.data?.error?.rows || []).map((x) => `<div class="error">第 ${x.line} 列：${esc(x.message)}</div>`).join('')}`;
    }
  };
  $('#csv-preview').onclick = () => send(true);
  $('#csv-apply').onclick = () => send(false);
  $('#csv-file').onchange = () => { $('#csv-apply').disabled = true; $('#csv-result').innerHTML = ''; };
};

// ---------------- 扣價規則 ----------------
views.rules = async (el) => {
  const { questions } = await api('GET', '/questions');
  el.innerHTML = `<h1>機況扣價規則</h1>
    <p class="muted">每題的選項對應扣價：百分比（依收購上限比例扣）或固定金額。勾選「不收購」時，選到此項會直接顯示不收購原因。</p>
    ${questions.map((q) => `
    <div class="card" data-question="${q.id}">
      <div class="row">
        <label style="flex:1">題目 <input data-qfield="title" value="${esc(q.title)}"></label>
        <label style="flex:1">說明 <input data-qfield="help" value="${esc(q.help || '')}"></label>
        <label>啟用 <select data-qfield="active"><option value="1" ${q.active ? 'selected' : ''}>啟用</option><option value="0" ${q.active ? '' : 'selected'}>停用</option></select></label>
        <button data-save-question="${q.id}">儲存題目</button>
      </div>
      <table><tr><th>選項</th><th>扣價類型</th><th>扣價值</th><th>不收購</th><th>不收購原因</th><th></th></tr>
      ${q.options.map((o) => `<tr data-option="${o.id}">
        <td><input data-field="label" value="${esc(o.label)}" style="width:100%"></td>
        <td><select data-field="deduct_type"><option value="percent" ${o.deduct_type === 'percent' ? 'selected' : ''}>%</option><option value="fixed" ${o.deduct_type === 'fixed' ? 'selected' : ''}>NT$</option></select></td>
        <td><input data-field="deduct_value" type="number" min="0" step="0.5" value="${o.deduct_value}" aria-label="${esc(q.title)} ${esc(o.label)} 扣價"></td>
        <td><input data-field="reject" type="checkbox" ${o.reject ? 'checked' : ''}></td>
        <td><input data-field="reject_reason" value="${esc(o.reject_reason || '')}"></td>
        <td><button data-save-option="${o.id}">儲存</button></td></tr>`).join('')}
      </table>
      <button data-add-option="${q.id}" style="margin-top:8px">＋ 新增選項</button>
    </div>`).join('')}`;
  el.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.saveOption) {
      const tr = b.closest('tr'); const f = (n) => $(`[data-field="${n}"]`, tr);
      const r = await run(() => api('PATCH', `/options/${b.dataset.saveOption}`, {
        label: f('label').value, deduct_type: f('deduct_type').value, deduct_value: Number(f('deduct_value').value), reject: f('reject').checked, reject_reason: f('reject_reason').value || null,
      }));
      if (r) toast('已儲存選項');
    }
    if (b.dataset.saveQuestion) {
      const card = b.closest('.card'); const f = (n) => $(`[data-qfield="${n}"]`, card);
      if (await run(() => api('PATCH', `/questions/${b.dataset.saveQuestion}`, { title: f('title').value, help: f('help').value, active: f('active').value === '1' }))) toast('已儲存題目');
    }
    if (b.dataset.addOption) {
      const label = prompt('選項文字'); if (!label) return;
      if (await run(() => api('POST', `/questions/${b.dataset.addOption}/options`, { label }))) route();
    }
  };
};

// ---------------- 試算 ----------------
views.simulate = async (el) => {
  const [{ models }, { questions }] = await Promise.all([api('GET', '/models'), api('GET', '/questions')]);
  const active = questions.filter((q) => q.active);
  el.innerHTML = `<h1>估價試算</h1><p class="muted">以目前價格與扣價規則試算，不會存入估價紀錄。</p>
    <div class="card"><div class="row">
      <label>機型 <select id="s-variant">${models.filter((m) => m.active).map((m) => `<optgroup label="${esc(m.name)}">${m.variants.filter((v) => v.active).map((v) => `<option value="${v.id}">${esc(m.name)} ${gb(v.storage_gb)}（${money(v.base_price)}）</option>`).join('')}</optgroup>`).join('')}</select></label></div>
      ${active.map((q) => `<div class="row"><label style="min-width:320px">${esc(q.title)} <select data-q="${esc(q.key)}">${q.options.map((o) => `<option value="${o.id}">${esc(o.label)}${o.deduct_value ? `（-${o.deduct_value}${o.deduct_type === 'percent' ? '%' : '元'}）` : ''}${o.reject ? '（不收購）' : ''}</option>`).join('')}</select></label></div>`).join('')}
      <button class="primary" id="s-run">試算</button>
    </div><div id="s-result"></div>`;
  $('#s-run').onclick = async () => {
    const answers = Object.fromEntries($$('[data-q]').map((s) => [s.dataset.q, Number(s.value)]));
    const r = await run(() => api('POST', '/preview-quote', { variant_id: Number($('#s-variant').value), answers }));
    if (!r) return;
    $('#s-result').innerHTML = `<div class="card" id="s-card">${r.accepted
      ? `<h2>估價：<span id="s-price">${money(r.price_low)} ~ ${money(r.price_high)}</span></h2><p class="muted">收購上限 ${money(r.base_price)}，百分比扣 ${r.percent}%，固定扣 ${money(r.fixed)}</p>`
      : `<h2 class="error">不收購</h2><p>${r.reasons.map(esc).join('<br>')}</p>`}</div>`;
  };
};

// ---------------- 預約名單 ----------------
const STATUS = { new: '待聯繫', contacted: '已聯繫', done: '已完成', cancelled: '已取消' };
views.leads = async (el) => {
  const { leads } = await api('GET', '/leads?limit=200');
  el.innerHTML = `<h1>預約名單</h1><div class="card">${leads.length ? `<table>
    <tr><th>時間</th><th>姓名</th><th>電話</th><th>方便聯絡</th><th>機型</th><th>估價</th><th>備註</th><th>狀態</th></tr>
    ${leads.map((l) => `<tr><td class="muted">${esc(l.created_at)}</td><td>${esc(l.name)}</td><td><a href="tel:${esc(l.phone)}">${esc(l.phone)}</a></td><td>${esc(l.contact_time || '')}</td>
      <td>${esc(l.model_name)} ${gb(l.storage_gb)}</td><td>${money(l.price_low)} ~ ${money(l.price_high)}</td><td>${esc(l.note || '')}</td>
      <td><select data-lead="${l.id}">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === l.status ? 'selected' : ''}>${v}</option>`).join('')}</select></td></tr>`).join('')}
    </table>` : '<p class="muted">尚無預約</p>'}</div>`;
  el.onchange = async (e) => { if (e.target.dataset.lead && await run(() => api('PATCH', `/leads/${e.target.dataset.lead}`, { status: e.target.value }))) toast('已更新狀態'); };
};

// ---------------- 估價紀錄 ----------------
views.quotes = async (el) => {
  const { quotes } = await api('GET', '/quotes?limit=200');
  el.innerHTML = `<h1>估價紀錄</h1><div class="card">${quotes.length ? `<table><tr><th>時間</th><th>機型</th><th>估價</th><th>結果</th><th>平台</th><th>編號</th></tr>
    ${quotes.map((q) => `<tr><td class="muted">${esc(q.created_at)}</td><td>${esc(q.model_name)} ${gb(q.storage_gb)}</td>
      <td>${q.accepted ? `${money(q.price_low)} ~ ${money(q.price_high)}` : '—'}</td><td>${q.accepted ? '<span class="badge ok">可收購</span>' : '<span class="badge no">不收購</span>'}</td>
      <td>${esc(q.platform)}</td><td class="muted">${esc(q.id.slice(0, 8))}</td></tr>`).join('')}</table>` : '<p class="muted">尚無估價紀錄</p>'}</div>`;
};

// ---------------- 異動紀錄 ----------------
const ACTIONS = { create: '新增', update: '修改', bulk_adjust: '批次調價', csv_import: 'CSV 匯入' };
const ENTITIES = { model: '機型', variant: '價格', question: '題目', option: '扣價選項', settings: '設定', lead: '預約' };
views.audit = async (el) => {
  const { entries } = await api('GET', '/audit?limit=200');
  const summary = (e) => {
    if (e.entity === 'variant' && e.action === 'update') return `${money(e.before.base_price)} → ${money(e.after.base_price)}${e.before.active !== e.after.active ? (e.after.active ? '（上架）' : '（下架）') : ''}`;
    if (e.action === 'bulk_adjust') return `${e.before.series || '全部'} ${e.before.value > 0 ? '+' : ''}${e.before.value}${e.before.mode === 'percent' ? '%' : '元'}，共 ${e.after.count} 筆`;
    if (e.action === 'csv_import') return `共 ${e.after.count} 筆`;
    return `<pre class="json">${esc(JSON.stringify(e.after, null, 1))}</pre>`;
  };
  el.innerHTML = `<h1>異動紀錄</h1><div class="card">${entries.length ? `<table><tr><th>時間</th><th>人員</th><th>動作</th><th>對象</th><th>內容</th></tr>
    ${entries.map((e) => `<tr><td class="muted">${esc(e.created_at)}</td><td>${esc(e.username)}</td><td>${ACTIONS[e.action] || esc(e.action)}</td><td>${ENTITIES[e.entity] || esc(e.entity)} ${esc(e.entity_id || '')}</td><td>${summary(e)}</td></tr>`).join('')}
    </table>` : '<p class="muted">尚無異動</p>'}</div>`;
};

// ---------------- 設定 ----------------
views.settings = async (el) => {
  const { settings: s } = await api('GET', '/settings');
  const isAdmin = me?.role === 'admin';
  el.innerHTML = `<h1>系統設定</h1><form class="card" id="set-form">
    <div class="row">
      <label>最低收購價 NT$ <input name="min_price" type="number" min="0" value="${s.min_price}"></label>
      <label>捨去單位 <select name="rounding">${[1, 10, 50, 100, 500, 1000].map((v) => `<option ${v === s.rounding ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>顯示區間幅度 % <input name="range_spread" type="number" min="0" max="50" step="1" value="${Math.round(s.range_spread * 100)}"></label>
      <label>百分比扣價上限 % <input name="max_percent" type="number" min="1" max="100" value="${s.max_percent}"></label>
    </div>
    <p class="muted">例：區間 5% 時，估價 NT$10,000 會顯示「NT$9,500 ~ 10,000」。</p>
    <button class="primary" ${isAdmin ? '' : 'disabled title="僅管理員可修改"'}>儲存設定</button></form>`;
  $('#set-form').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    if (await run(() => api('PUT', '/settings', { min_price: Number(f.get('min_price')), rounding: Number(f.get('rounding')), range_spread: Number(f.get('range_spread')) / 100, max_percent: Number(f.get('max_percent')) }))) toast('已儲存設定');
  };
};

boot();
