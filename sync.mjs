const BK_URL = 'https://api.businesskoro.com/api/v1/storefront/products';
const LINE = '━━━━━━━━━━━━━━━━━━━━';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const tgE = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const str = v => String(v ?? '');
const vk = s => String(s == null ? '' : s).trim().toLowerCase();
const BD = () => new Date().toLocaleString('en-GB', {
  timeZone: 'Asia/Dhaka', day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hour12: true
});

function fromFsVal(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFsVal);
  if ('mapValue' in v) return fromFsFields(v.mapValue.fields || {});
  return null;
}
function fromFsFields(f) {
  const o = {};
  for (const k of Object.keys(f || {})) o[k] = fromFsVal(f[k]);
  return o;
}
function toFsVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return v.length ? { arrayValue: { values: v.map(toFsVal) } } : { arrayValue: {} };
  if (typeof v === 'object') {
    const fields = {};
    for (const k of Object.keys(v)) fields[k] = toFsVal(v[k]);
    return Object.keys(fields).length ? { mapValue: { fields } } : { mapValue: {} };
  }
  return { stringValue: String(v) };
}

function getAllImgs(p) {
  const arr = Array.isArray(p && p.images) ? p.images : [];
  return arr.map(x => typeof x === 'string' ? x : (x && (x.url || x.src))).filter(u => u && /^https?:\/\//i.test(u));
}

function getCatName(p) {
  let c = p.category ?? p.categories ?? p.categoryName ?? p.productCategory;
  if (Array.isArray(c)) c = c[0];
  if (c && typeof c === 'object') c = c.name || c.title || c.categoryName;
  return clip(c, 50) || 'General';
}

function calcPrices(p) {
  const sug = Math.round(Number(p.suggestedPrice) || 0), mp = p.minimumSellingPrice || {};
  const minSell = Number(mp.customerPaysDelivery) || ((Number(p.costPrice) || 0) + (Number(p.packagingCost) || 0));
  const wholesale = Math.round(Number(p.costPrice) || minSell || 0);
  const offer = sug;
  let regular = Math.round(sug * 115 / 100 / 10) * 10;
  if (regular <= offer) regular = offer + 10;
  return { regular: sug ? regular : 0, offer, wholesale };
}

function applySmartRound(price, minFloor, mode) {
  let p = Math.round(Number(price) || 0);
  if (!p || !mode || mode === 'none') return p;
  if (mode === '50') {
    const rem = p % 10;
    if (rem >= 1 && rem <= 4) p -= rem;
    else if (rem >= 6) p += (10 - rem);
  } else if (mode === '0') p = Math.round(p / 10) * 10;
  else if (mode === '9') p = Math.floor(p / 10) * 10 + 9;
  else if (mode === '99') p = Math.floor(p / 100) * 100 + 99;
  if (minFloor > 0 && p < minFloor) {
    if (mode === '50') p = Math.ceil(minFloor / 5) * 5;
    else if (mode === '0') p = Math.ceil(minFloor / 10) * 10;
    else if (mode === '9') { p = Math.floor(minFloor / 10) * 10 + 9; if (p < minFloor) p += 10; }
    else if (mode === '99') { p = Math.floor(minFloor / 100) * 100 + 99; if (p < minFloor) p += 100; }
  }
  return p;
}

function calcMarginOffer(sug, wholesale, pct, mode) {
  const s = Math.round(Number(sug) || 0), w = Math.round(Number(wholesale) || 0), d = Math.min(100, Math.max(0, Number(pct) || 0));
  let off = s;
  if (d > 0 && w > 0 && s > w) off = Math.max(w, Math.round(s - ((s - w) * (d / 100))));
  return applySmartRound(off, w, mode);
}

function mapVariants(p, offer) {
  const colors = [], sizes = [], adv = [];
  (Array.isArray(p.variants) ? p.variants : []).forEach(v => {
    const c = clip(v.color, 40), s = clip(v.size, 40);
    if (c && !colors.includes(c)) colors.push(c);
    if (s && !sizes.includes(s)) sizes.push(s);
    if (c || s) adv.push({ size: s, color: c, price: offer, stock: v.inStock === false ? 0 : '' });
  });
  return { colors: colors.join(', '), sizes: sizes.join(', '), adv };
}

async function sendTgRaw(env, text) {
  if (!env.TG_TOKEN || !env.TG_CHAT) return;
  await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TG_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true })
  });
}

async function sendTgChunks(env, fullText) {
  const lines = String(fullText || '').split('\n');
  let buf = '';
  for (const line of lines) {
    if ((buf + '\n' + line).length > 3700) {
      if (buf) await sendTgRaw(env, buf);
      buf = line;
    } else {
      buf = buf ? (buf + '\n' + line) : line;
    }
  }
  if (buf) await sendTgRaw(env, buf);
}

async function sendTgPhoto(env, photoUrl, caption) {
  if (!env.TG_TOKEN || !env.TG_CHAT) return;
  if (photoUrl && /^https?:\/\//i.test(photoUrl) && caption.length <= 980) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendPhoto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: env.TG_CHAT, photo: photoUrl, caption, parse_mode: 'HTML' })
      });
      if (r.ok) return;
    } catch (e) {}
  }
  await sendTgChunks(env, caption);
}

async function safeJson(res) {
  const txt = await res.text();
  try { return { json: JSON.parse(txt), txt }; } catch (e) { return { json: null, txt }; }
}

async function readDocSafe(url, hdr) {
  try {
    const r = await fetch(url, { headers: hdr });
    if (!r.ok) return {};
    const { json } = await safeJson(r);
    return json ? fromFsFields(json.fields || {}) : {};
  } catch (e) { return {}; }
}

async function fbSignIn(env) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${env.FB_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASS, returnSecureToken: true })
  });
  const { json: j, txt } = await safeJson(r);
  if (!r.ok || !j || !j.idToken) throw new Error('Firebase Auth failed: ' + ((j && j.error && j.error.message) || txt.slice(0, 80) || r.status));
  return j.idToken;
}

async function fetchBkProducts(bkKey) {
  let lastErr = 'Unknown error';
  for (let i = 0; i < 2; i++) {
    try {
      const ar = await fetch(BK_URL, { headers: { 'x-api-key': bkKey, 'Accept': 'application/json' } });
      const { json: aj, txt } = await safeJson(ar);
      const list = (aj && Array.isArray(aj.data)) ? aj.data : (Array.isArray(aj) ? aj : []);
      if (ar.ok && (!aj || aj.success !== false) && list.length) return list;
      lastErr = `BusinessKoro API ডাউন (HTTP ${ar.status}): ${(aj && (aj.message || aj.error)) || txt.slice(0, 80)}`;
      if (ar.status < 500) break;
    } catch (e) { lastErr = e.message; }
    if (i === 0) await sleep(2000);
  }
  const err = new Error(lastErr);
  err.isTransientApi = /HTTP 5\d\d|timeout|network/i.test(lastErr);
  throw err;
}

async function runSync(env) {
  const pid = env.FB_PROJECT_ID;
  const fsBase = `https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents`;
  const docPrefix = `projects/${pid}/databases/(default)/documents`;
  const token = await fbSignIn(env);
  const authHdr = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // 1) Read config & categories in parallel
  const [bkDoc, priceDoc, costsDoc, seenDoc, catsRes] = await Promise.all([
    env.BK_KEY ? Promise.resolve({}) : readDocSafe(`${fsBase}/private/businesskoro`, authHdr),
    readDocSafe(`${fsBase}/private/pricing`, authHdr),
    readDocSafe(`${fsBase}/private/costs`, authHdr),
    readDocSafe(`${fsBase}/private/bk_seen`, authHdr),
    fetch(`${fsBase}/categories?pageSize=300`, { headers: authHdr }).then(safeJson).catch(() => ({ json: null }))
  ]);

  const bkKey = env.BK_KEY || bkDoc.key || '';
  if (!bkKey) throw new Error('BK_KEY পাওয়া যায়নি');

  const discountPct = Math.min(100, Math.max(0, Number(priceDoc.discountPct) || 0));
  const roundMode = priceDoc.roundMode || 'none';
  const ruleNote = [discountPct > 0 ? `Disc ${discountPct}%` : '', roundMode !== 'none' ? `Round ${roundMode}` : ''].filter(Boolean).join(' • ');
  const costsMap = costsDoc || {};

  // Build category map + helper to auto-create missing categories
  const catMap = {}; let maxCatOrder = 0;
  ((catsRes && catsRes.json && catsRes.json.documents) || []).forEach(d => {
    const f = fromFsFields(d.fields || {});
    const id = d.name.split('/').pop();
    if (f.name) catMap[vk(f.name)] = { id, name: f.name };
    maxCatOrder = Math.max(maxCatOrder, Number(f.order) || 0);
  });
  async function ensureCategory(name) {
    const k = vk(name);
    if (catMap[k]) return catMap[k];
    const cr = await fetch(`${fsBase}/categories`, {
      method: 'POST', headers: authHdr,
      body: JSON.stringify({ fields: { name: toFsVal(name), order: toFsVal(++maxCatOrder) } })
    });
    const { json } = await safeJson(cr);
    const id = json && json.name ? json.name.split('/').pop() : 'cat_' + Date.now();
    const obj = { id, name };
    catMap[k] = obj;
    return obj;
  }

  // 2) Fetch BusinessKoro API products
  const apiList = await fetchBkProducts(bkKey);
  const apiMap = new Map(apiList.map(x => [String(x.id), x]));

  const prevWarns = (seenDoc.warnedMap && typeof seenDoc.warnedMap === 'object') ? seenDoc.warnedMap : {};
  const nextWarns = {};

  // 3) Fetch Firestore products
  const storeProds = [];
  let tok = '';
  for (let page = 0; page < 10; page++) {
    const pr = await fetch(`${fsBase}/products?pageSize=300${tok ? '&pageToken=' + encodeURIComponent(tok) : ''}`, { headers: authHdr });
    const { json: pj, txt } = await safeJson(pr);
    if (!pr.ok || !pj) throw new Error('Firestore read failed: ' + (txt.slice(0, 80) || pr.status));
    (pj.documents || []).forEach(d => storeProds.push({ id: d.name.split('/').pop(), ...fromFsFields(d.fields || {}) }));
    tok = pj.nextPageToken || '';
    if (!tok) break;
  }

  const apiProds = storeProds.filter(p => p.bkProductId);
  const presentMap = new Map();
  const writes = [], removedList = [], autoAddedList = [], updatedLines = [], priceWarns = [], costUpdates = {};
  let deleted = 0, added = 0, updated = 0;

  // 4) Remove missing OR Stock-Out products immediately
  const missingFromApi = apiProds.filter(p => !apiMap.has(String(p.bkProductId)));
  const massMissing = missingFromApi.length > Math.max(5, Math.floor(apiProds.length * 0.5));
  if (massMissing) {
    await sendTgRaw(env, `⚠️ <b>সতর্কতা: API ডাটা অসম্পূর্ণ</b>\n${LINE}\nAPI থেকে হঠাৎ <b>${missingFromApi.length}/${apiProds.length}</b>টি প্রোডাক্ট অনুপস্থিত! অটো-ডিলিট করা হয়নি।\n🕒 ${BD()}`);
  }

  for (const p of apiProds) {
    const aid = String(p.bkProductId);
    const ap = apiMap.get(aid);
    if (!ap) {
      if (!massMissing) {
        writes.push({ delete: `${docPrefix}/products/${p.id}` });
        costUpdates[p.id] = null;
        removedList.push({ title: p.title, price: p.offerPrice || 0, img: p.imgUrl || '', reason: 'API থেকে সরানো হয়েছে' });
        deleted++;
      }
      continue;
    }
    if (ap.inStock === false) {
      // স্টক আউট হলে সাথে সাথে স্টোর থেকে রিমুভ হবে!
      writes.push({ delete: `${docPrefix}/products/${p.id}` });
      costUpdates[p.id] = null;
      removedList.push({ title: p.title, price: p.offerPrice || 0, img: p.imgUrl || '', reason: 'স্টক আউট (Out of Stock)' });
      deleted++;
      continue;
    }
    presentMap.set(aid, p);
  }

  // 5) Sync existing In-Stock products (respecting lockPrice, discountPct, roundMode; never touching regularPrice)
  for (const [aid, p] of presentMap) {
    const ap = apiMap.get(aid);
    const pr = calcPrices(ap);
    if (pr.wholesale > 0 && Number(costsMap[p.id]) !== pr.wholesale) costUpdates[p.id] = pr.wholesale;

    if (p.lockPrice) {
      const vLock = mapVariants(ap, Number(p.offerPrice) || pr.offer);
      const varChanged = str(p.sizes) !== vLock.sizes || str(p.colors) !== vLock.colors;
      const stockChanged = str(p.stock) !== '';
      if (varChanged) {
        writes.push({ update: { name: `${docPrefix}/products/${p.id}`, fields: { stock: toFsVal(''), sizes: toFsVal(vLock.sizes), colors: toFsVal(vLock.colors), advancedVariants: toFsVal(vLock.adv) } }, updateMask: { fieldPaths: ['stock', 'sizes', 'colors', 'advancedVariants'] } });
        updatedLines.push(`<b>${tgE(clip(p.title, 40))}</b>\n    • 🔒 Price Locked | Variants Updated`);
        updated++;
      } else if (stockChanged) {
        writes.push({ update: { name: `${docPrefix}/products/${p.id}`, fields: { stock: toFsVal('') } }, updateMask: { fieldPaths: ['stock'] } });
        updated++;
      }
      continue;
    }

    const badPrice = pr.offer < 10 || (pr.wholesale > 0 && pr.offer < pr.wholesale);
    if (badPrice) {
      const wSig = `${pr.offer}<${pr.wholesale}`;
      nextWarns[p.id] = wSig;
      if (prevWarns[p.id] !== wSig) priceWarns.push(`<b>${tgE(clip(p.title, 40))}</b> — API ৳${pr.offer} &lt; Cost ৳${pr.wholesale}`);
      continue;
    }

    const finalOffer = calcMarginOffer(pr.offer, pr.wholesale, discountPct, roundMode);
    const v = mapVariants(ap, finalOffer);
    const needReg = !p.regularPrice;
    const priceChanged = str(p.offerPrice) !== String(finalOffer);
    const stockChanged = str(p.stock) !== '';
    const varChanged = str(p.sizes) !== v.sizes || str(p.colors) !== v.colors;

    if (priceChanged || stockChanged || varChanged || needReg) {
      const fields = { offerPrice: toFsVal(String(finalOffer)), stock: toFsVal(''), sizes: toFsVal(v.sizes), colors: toFsVal(v.colors), advancedVariants: toFsVal(v.adv) };
      const mask = ['offerPrice', 'stock', 'sizes', 'colors', 'advancedVariants'];
      if (needReg) { fields.regularPrice = toFsVal(String(pr.regular)); mask.push('regularPrice'); }
      writes.push({ update: { name: `${docPrefix}/products/${p.id}`, fields }, updateMask: { fieldPaths: mask } });
      if (priceChanged) updatedLines.push(`<b>${tgE(clip(p.title, 40))}</b>\n    • 💰 ৳${p.offerPrice || 0} ➜ <b>৳${finalOffer}</b>`);
      else if (varChanged) updatedLines.push(`<b>${tgE(clip(p.title, 40))}</b>\n    • 🎨 Variants Updated`);
      updated++;
    }
  }

  // 6) Auto-Upload any In-Stock API product not currently in store!
  for (const ap of apiList) {
    if (ap.inStock === false) continue;
    const aid = String(ap.id);
    if (presentMap.has(aid)) continue;

    const pr = calcPrices(ap);
    const newId = 'bk_' + aid.replace(/[^A-Za-z0-9_-]/g, '');
    if (!pr.regular || pr.offer < 10 || (pr.wholesale > 0 && pr.offer < pr.wholesale)) {
      const wSig = `${pr.offer}<${pr.wholesale}`;
      nextWarns[newId] = wSig;
      if (prevWarns[newId] !== wSig) priceWarns.push(`<b>${tgE(clip(ap.name, 40))}</b> — আপলোড ব্লকড (API ৳${pr.offer} &lt; Cost ৳${pr.wholesale})`);
      continue;
    }

    const cat = await ensureCategory(getCatName(ap));
    const finalOffer = calcMarginOffer(pr.offer, pr.wholesale, discountPct, roundMode);
    const images = getAllImgs(ap), v = mapVariants(ap, finalOffer);

    writes.push({
      update: {
        name: `${docPrefix}/products/${newId}`,
        fields: {
          title: toFsVal(clip(ap.name, 150)),
          imgUrl: toFsVal(images[0] || ''),
          images: toFsVal(images),
          regularPrice: toFsVal(String(pr.regular)),
          offerPrice: toFsVal(String(finalOffer)),
          stock: toFsVal(''),
          description: toFsVal(String(ap.description || '')),
          sizes: toFsVal(v.sizes),
          colors: toFsVal(v.colors),
          advancedVariants: toFsVal(v.adv),
          categoryId: toFsVal(cat.id),
          categoryName: toFsVal(cat.name),
          createdAt: { timestampValue: new Date().toISOString() },
          bkProductId: toFsVal(aid),
          source: toFsVal('businesskoro'),
          isTrending: toFsVal(false),
          lockPrice: toFsVal(false)
        }
      }
    });
    if (pr.wholesale > 0) costUpdates[newId] = pr.wholesale;
    autoAddedList.push({ title: ap.name, cat: cat.name, img: images[0] || '', wholesale: pr.wholesale, sell: finalOffer });
    added++;
  }

  if (Object.keys(costUpdates).length) {
    const cFields = {};
    for (const k of Object.keys(costUpdates)) cFields[k] = toFsVal(costUpdates[k]);
    writes.push({ update: { name: `${docPrefix}/private/costs`, fields: cFields }, updateMask: { fieldPaths: Object.keys(costUpdates).map(k => '`' + k.replace(/[`\\]/g, '\\$&') + '`') } });
  }

  if (JSON.stringify(nextWarns) !== JSON.stringify(prevWarns)) {
    writes.push({
      update: { name: `${docPrefix}/private/bk_seen`, fields: { warnedMap: toFsVal(nextWarns), updatedAt: toFsVal(new Date().toISOString()) } },
      updateMask: { fieldPaths: ['warnedMap', 'updatedAt'] }
    });
  }

  // 7) Commit to Firestore in batches of 400
  for (let i = 0; i < writes.length; i += 400) {
    const cr = await fetch(`${fsBase}:commit`, { method: 'POST', headers: authHdr, body: JSON.stringify({ writes: writes.slice(i, i + 400) }) });
    if (!cr.ok) throw new Error('Firestore commit failed: ' + (await cr.text()).slice(0, 120));
  }

  // 8) Professional Telegram Alerts
  if (autoAddedList.length) {
    if (autoAddedList.length <= 4) {
      for (const it of autoAddedList) {
        const pf = it.sell - it.wholesale;
        await sendTgPhoto(env, it.img, `🚀 <b>নতুন প্রোডাক্ট অটো-আপলোড হয়েছে!</b>\n${LINE}\n🛍️ <b>${tgE(clip(it.title, 65))}</b>\n📂 ক্যাটাগরি: <code>${tgE(it.cat)}</code>\n${LINE}\n💵 পাইকারি: <b>৳${it.wholesale}</b>\n🏷️ সেল প্রাইস: <b>৳${it.sell}</b>\n📈 লাভ: <b>${pf >= 0 ? '+' : ''}৳${pf}</b>\n📦 স্টক: <b>✅ লাইভ (In Stock)</b>${ruleNote ? `\n⚙️ রুল: <code>${tgE(ruleNote)}</code>` : ''}\n🕒 ${BD()}`);
      }
    } else {
      await sendTgPhoto(env, autoAddedList[0].img, `🚀 <b>${autoAddedList.length}টি প্রোডাক্ট অটো-আপলোড হয়েছে!</b>\n${LINE}\nনতুন বা স্টকে ফেরা সব প্রোডাক্ট সাইটে লাইভ হয়ে গেছে।\n🕒 ${BD()}`);
      await sendTgChunks(env, `📋 <b>অটো-আপলোড তালিকা (${autoAddedList.length})</b>\n${LINE}\n` + autoAddedList.map((x, i) => `${i + 1}. <b>${tgE(clip(x.title, 48))}</b> — Wholesale ৳${x.wholesale} | Sell <b>৳${x.sell}</b>`).join('\n'));
    }
  }

  if (deleted) {
    if (deleted === 1) {
      const r0 = removedList[0];
      await sendTgPhoto(env, r0.img, `🗑️ <b>স্টোর থেকে অটো-রিমুভ হয়েছে</b>\n${LINE}\n🛍️ <b>${tgE(clip(r0.title, 65))}</b>\n🏷️ দাম: <b>৳${r0.price}</b>\n📌 কারণ: <b>${tgE(r0.reason)}</b>\n🕒 ${BD()}`);
    } else {
      await sendTgChunks(env, `🗑️ <b>অটো-রিমুভ (${deleted}টি)</b>\n${LINE}\n` + removedList.map((r, i) => `${i + 1}. <b>${tgE(clip(r.title, 45))}</b> (৳${r.price}) — ${tgE(r.reason)}`).join('\n') + `\n🕒 ${BD()}`);
    }
  }

  if (updatedLines.length) {
    await sendTgChunks(env, `🔄 <b>প্রোডাক্ট অটো-আপডেট (${updatedLines.length}টি)</b>\n${LINE}\n${ruleNote ? `⚙️ <code>${tgE(ruleNote)}</code>\n\n` : ''}${updatedLines.join('\n')}\n${LINE}\n🕒 ${BD()}`);
  }

  if (priceWarns.length) {
    await sendTgChunks(env, `⚠️ <b>কম দাম হওয়ায় ব্লকড (${priceWarns.length})</b>\n${LINE}\n${priceWarns.map((w, i) => `${i + 1}. ${w}`).join('\n')}\n🕒 ${BD()}`);
  }

  return { ok: true, discountPct, roundMode, apiTotal: apiList.length, autoAdded: added, deleted, updated, priceWarns: priceWarns.length };
}

(async function main() {
  try {
    const res = await runSync(process.env);
    console.log(JSON.stringify(res, null, 2));
  } catch (err) {
    console.error(err);
    if (err.isTransientApi && !(new Date().getHours() % 3 === 0 && new Date().getMinutes() < 15)) return;
    await sendTgRaw(process.env, `❌ <b>সিস্টেম এরর (24/7 Sync)</b>\n${LINE}\n${tgE(err.message)}\n🕒 ${BD()}`);
    if (!err.isTransientApi) process.exit(1);
  }
})();
