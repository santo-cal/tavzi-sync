const BK_URL = 'https://api.businesskoro.com/api/v1/storefront/products';
const LINE = '━━━━━━━━━━━━━━━━━━━━';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const tgE = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const str = v => String(v ?? '');
const BD = () => new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });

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

function getFirstImg(p) {
  const arr = Array.isArray(p && p.images) ? p.images : [];
  for (const x of arr) {
    const u = typeof x === 'string' ? x : (x && (x.url || x.src));
    if (u && /^https?:\/\//i.test(u)) return u;
  }
  return '';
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

function buildCard(badge, it, ruleNote) {
  const profit = it.sell - it.wholesale;
  return `${badge}\n${LINE}\n🛍️ <b>${tgE(clip(it.title, 65))}</b>\n📂 ক্যাটাগরি: <code>${tgE(it.cat)}</code>\n${LINE}\n💵 পাইকারি: <b>৳${it.wholesale}</b>\n🏷️ সেল: <b>৳${it.sell}</b>\n📈 লাভ: <b>${profit >= 0 ? '+' : ''}৳${profit}</b>\n📦 স্টক: <b>${it.stockTxt}</b>${ruleNote ? `\n⚙️ রুল: <code>${tgE(ruleNote)}</code>` : ''}\n${LINE}\n👉 <b>API Integration</b> থেকে ১ ক্লিকে আপলোড করুন।\n🕒 ${BD()}`;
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

  const [bkDoc, priceDoc, costsDoc, seenDoc] = await Promise.all([
    env.BK_KEY ? Promise.resolve({}) : readDocSafe(`${fsBase}/private/businesskoro`, authHdr),
    readDocSafe(`${fsBase}/private/pricing`, authHdr),
    readDocSafe(`${fsBase}/private/costs`, authHdr),
    readDocSafe(`${fsBase}/private/bk_seen`, authHdr)
  ]);

  const bkKey = env.BK_KEY || bkDoc.key || '';
  if (!bkKey) throw new Error('BK_KEY পাওয়া যায়নি');

  const discountPct = Math.min(100, Math.max(0, Number(priceDoc.discountPct) || 0));
  const roundMode = priceDoc.roundMode || 'none';
  const ruleNote = [discountPct > 0 ? `Disc ${discountPct}%` : '', roundMode !== 'none' ? `Round ${roundMode}` : ''].filter(Boolean).join(' • ');
  const costsMap = costsDoc || {};

  const apiList = await fetchBkProducts(bkKey);
  const apiMap = new Map(apiList.map(x => [String(x.id), x]));

  const seenInit = Array.isArray(seenDoc.ids) && seenDoc.ids.length > 0;
  const seenSet = new Set((seenDoc.ids || []).map(String));
  const removedSet = new Set((seenDoc.removedIds || []).map(String));
  const prevMissSet = new Set((seenDoc.pendingMiss || []).map(String));
  const prevWarns = (seenDoc.warnedMap && typeof seenDoc.warnedMap === 'object') ? seenDoc.warnedMap : {};
  const nextWarns = {}, nextMissSet = new Set();
  const currentApiIds = [...apiMap.keys()];
  const newProducts = [], readdedProducts = [];

  if (seenInit) {
    for (const ap of apiList) {
      const aid = String(ap.id);
      if (!seenSet.has(aid)) {
        const pr = calcPrices(ap), sell = calcMarginOffer(pr.offer, pr.wholesale, discountPct, roundMode);
        const obj = { title: ap.name, cat: getCatName(ap), img: getFirstImg(ap), wholesale: pr.wholesale, sell, stockTxt: ap.inStock === false ? '❌ Out of Stock' : '✅ In Stock' };
        if (removedSet.has(aid)) { readdedProducts.push(obj); removedSet.delete(aid); }
        else newProducts.push(obj);
      }
    }
  }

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
  const removed = apiProds.filter(p => !apiMap.has(String(p.bkProductId)));
  const present = apiProds.filter(p => apiMap.has(String(p.bkProductId)));

  const writes = [], removedList = [], updatedLines = [], priceWarns = [], costUpdates = {};
  let deleted = 0, updated = 0, outCount = 0;

  if (removed.length) {
    if (removed.length > Math.max(5, Math.floor(apiProds.length * 0.5))) {
      await sendTgRaw(env, `⚠️ <b>সতর্কতা: API ডাটা অসম্পূর্ণ</b>\n${LINE}\nAPI থেকে হঠাৎ <b>${removed.length}/${apiProds.length}</b>টি প্রোডাক্ট অনুপস্থিত! অটো-ডিলিট করা হয়নি।\n🕒 ${BD()}`);
    } else {
      for (const p of removed) {
        if (prevMissSet.has(p.id)) {
          writes.push({ delete: `${docPrefix}/products/${p.id}` });
          costUpdates[p.id] = null;
          removedSet.add(String(p.bkProductId));
          removedList.push({ title: p.title, price: p.offerPrice || 0, img: p.imgUrl || '', cat: p.categoryName || 'General' });
          deleted++;
        } else {
          nextMissSet.add(p.id);
          if (str(p.stock) !== '0') {
            writes.push({ update: { name: `${docPrefix}/products/${p.id}`, fields: { stock: toFsVal('0') } }, updateMask: { fieldPaths: ['stock'] } });
          }
        }
      }
    }
  }

  for (const p of present) {
    const ap = apiMap.get(String(p.bkProductId));
    const pr = calcPrices(ap), newStock = ap.inStock === false ? '0' : '';
    if (newStock === '0') outCount++;
    if (pr.wholesale > 0 && Number(costsMap[p.id]) !== pr.wholesale) costUpdates[p.id] = pr.wholesale;
    const stockLabel = newStock === '0' ? '❌ Out' : '✅ In Stock';

    if (p.lockPrice) {
      const vLock = mapVariants(ap, Number(p.offerPrice) || pr.offer);
      const varChanged = str(p.sizes) !== vLock.sizes || str(p.colors) !== vLock.colors;
      const stockChanged = str(p.stock) !== newStock;
      if (varChanged) {
        writes.push({ update: { name: `${docPrefix}/products/${p.id}`, fields: { stock: toFsVal(newStock), sizes: toFsVal(vLock.sizes), colors: toFsVal(vLock.colors), advancedVariants: toFsVal(vLock.adv) } }, updateMask: { fieldPaths: ['stock', 'sizes', 'colors', 'advancedVariants'] } });
        updatedLines.push(`<b>${tgE(clip(p.title, 40))}</b>\n    • 🔒 Price Locked | ${stockLabel} | Variants Updated`);
        updated++;
      } else if (stockChanged) {
        writes.push({ update: { name: `${docPrefix}/products/${p.id}`, fields: { stock: toFsVal(newStock) } }, updateMask: { fieldPaths: ['stock'] } });
        updatedLines.push(`<b>${tgE(clip(p.title, 40))}</b>\n    • 🔒 Price Locked | ${stockLabel}`);
        updated++;
      }
      continue;
    }

    const badPrice = pr.offer < 10 || (pr.wholesale > 0 && pr.offer < pr.wholesale);
    if (badPrice) {
      const wSig = `${pr.offer}<${pr.wholesale}`;
      nextWarns[p.id] = wSig;
      if (prevWarns[p.id] !== wSig) priceWarns.push(`<b>${tgE(clip(p.title, 40))}</b> — API ৳${pr.offer} &lt; Cost ৳${pr.wholesale}`);
      if (str(p.stock) !== newStock) {
        writes.push({ update: { name: `${docPrefix}/products/${p.id}`, fields: { stock: toFsVal(newStock) } }, updateMask: { fieldPaths: ['stock'] } });
        updatedLines.push(`<b>${tgE(clip(p.title, 40))}</b>\n    • ${stockLabel}`);
        updated++;
      }
      continue;
    }

    const finalOffer = calcMarginOffer(pr.offer, pr.wholesale, discountPct, roundMode);
    const v = mapVariants(ap, finalOffer);
    const needReg = !p.regularPrice;
    const priceChanged = str(p.offerPrice) !== String(finalOffer);
    const stockChanged = str(p.stock) !== newStock;
    const varChanged = str(p.sizes) !== v.sizes || str(p.colors) !== v.colors;

    if (priceChanged || stockChanged || varChanged || needReg) {
      const fields = { offerPrice: toFsVal(String(finalOffer)), stock: toFsVal(newStock), sizes: toFsVal(v.sizes), colors: toFsVal(v.colors), advancedVariants: toFsVal(v.adv) };
      const mask = ['offerPrice', 'stock', 'sizes', 'colors', 'advancedVariants'];
      if (needReg) { fields.regularPrice = toFsVal(String(pr.regular)); mask.push('regularPrice'); }
      writes.push({ update: { name: `${docPrefix}/products/${p.id}`, fields }, updateMask: { fieldPaths: mask } });
      const notes = [];
      if (priceChanged) notes.push(`💰 ৳${p.offerPrice || 0} ➜ <b>৳${finalOffer}</b>`);
      if (stockChanged) notes.push(stockLabel);
      if (varChanged && !priceChanged && !stockChanged) notes.push('🎨 Variants');
      updatedLines.push(`<b>${tgE(clip(p.title, 40))}</b>\n    • ${notes.join(' | ') || 'Updated'}`);
      updated++;
    }
  }

  if (Object.keys(costUpdates).length) {
    const cFields = {};
    for (const k of Object.keys(costUpdates)) cFields[k] = toFsVal(costUpdates[k]);
    writes.push({ update: { name: `${docPrefix}/private/costs`, fields: cFields }, updateMask: { fieldPaths: Object.keys(costUpdates).map(k => '`' + k.replace(/[`\\]/g, '\\$&') + '`') } });
  }

  const removedArr = [...removedSet].slice(-300);
  const missArr = [...nextMissSet];
  const idsChanged = currentApiIds.length !== seenSet.size || currentApiIds.some(id => !seenSet.has(id));
  const seenChanged = !seenInit || idsChanged || newProducts.length > 0 || readdedProducts.length > 0 ||
    removedArr.length !== (seenDoc.removedIds || []).length ||
    JSON.stringify(missArr) !== JSON.stringify((seenDoc.pendingMiss || []).map(String)) ||
    JSON.stringify(nextWarns) !== JSON.stringify(prevWarns);

  if (seenChanged) {
    writes.push({
      update: { name: `${docPrefix}/private/bk_seen`, fields: { ids: toFsVal(currentApiIds), removedIds: toFsVal(removedArr), pendingMiss: toFsVal(missArr), warnedMap: toFsVal(nextWarns), updatedAt: toFsVal(new Date().toISOString()) } },
      updateMask: { fieldPaths: ['ids', 'removedIds', 'pendingMiss', 'warnedMap', 'updatedAt'] }
    });
  }

  for (let i = 0; i < writes.length; i += 450) {
    const cr = await fetch(`${fsBase}:commit`, { method: 'POST', headers: authHdr, body: JSON.stringify({ writes: writes.slice(i, i + 450) }) });
    if (!cr.ok) throw new Error('Firestore commit failed: ' + (await cr.text()).slice(0, 120));
  }

  if (newProducts.length) {
    if (newProducts.length <= 4) {
      for (const it of newProducts) await sendTgPhoto(env, it.img, buildCard('🆕 <b>নতুন প্রোডাক্ট যুক্ত হয়েছে</b>', it, ruleNote));
    } else {
      await sendTgPhoto(env, newProducts[0].img, `🆕 <b>API-তে ${newProducts.length}টি নতুন প্রোডাক্ট এসেছে!</b>\n${LINE}\nএডমিন প্যানেলের <b>API Integration</b> থেকে আপলোড করুন।\n🕒 ${BD()}`);
      await sendTgChunks(env, `📋 <b>নতুন প্রোডাক্ট (${newProducts.length})</b>\n${LINE}\n` + newProducts.map((x, i) => `${i + 1}. <b>${tgE(clip(x.title, 48))}</b>\n    • Wholesale ৳${x.wholesale} | Sell ৳${x.sell} | ${x.stockTxt}`).join('\n'));
    }
  }

  if (readdedProducts.length) {
    if (readdedProducts.length <= 4) {
      for (const it of readdedProducts) await sendTgPhoto(env, it.img, buildCard('♻️ <b>বাদ পড়া প্রোডাক্ট ফিরে এসেছে</b>', it, ruleNote));
    } else {
      await sendTgChunks(env, `♻️ <b>পুনরায় ফিরে আসা প্রোডাক্ট (${readdedProducts.length})</b>\n${LINE}\n` + readdedProducts.map((x, i) => `${i + 1}. <b>${tgE(clip(x.title, 48))}</b>\n    • Wholesale ৳${x.wholesale} | Sell ৳${x.sell} | ${x.stockTxt}`).join('\n') + `\n🕒 ${BD()}`);
    }
  }

  if (deleted) {
    if (deleted === 1) {
      const r0 = removedList[0];
      await sendTgPhoto(env, r0.img, `🗑️ <b>স্টোর থেকে অটো-ডিলিট করা হয়েছে</b>\n${LINE}\n🛍️ <b>${tgE(clip(r0.title, 65))}</b>\n📂 ক্যাটাগরি: <code>${tgE(r0.cat)}</code>\n🏷️ দাম: <b>৳${r0.price}</b>\n${LINE}\n📌 API থেকে পরপর ২ বার অনুপস্থিত থাকায় সরানো হয়েছে।\n🕒 ${BD()}`);
    } else {
      await sendTgChunks(env, `🗑️ <b>API থেকে রিমুভ → অটো ডিলিট (${deleted})</b>\n${LINE}\n` + removedList.map((r, i) => `${i + 1}. <b>${tgE(clip(r.title, 48))}</b> (৳${r.price})`).join('\n') + `\n🕒 ${BD()}`);
    }
  }

  if (updated) {
    await sendTgChunks(env, `🔄 <b>অটো সিঙ্ক আপডেট (${updated}টি)</b>\n${LINE}\n${ruleNote ? `⚙️ <code>${tgE(ruleNote)}</code> | ` : ''}🚫 স্টক আউট: <b>${outCount}</b>টি\n\n${updatedLines.join('\n')}\n${LINE}\n🕒 ${BD()}`);
  }

  if (priceWarns.length) {
    await sendTgChunks(env, `⚠️ <b>অস্বাভাবিক কম দাম ব্লকড (${priceWarns.length})</b>\n${LINE}\n${priceWarns.map((w, i) => `${i + 1}. ${w}`).join('\n')}\n${LINE}\n🕒 ${BD()}`);
  }

  return { ok: true, discountPct, roundMode, checked: apiProds.length, newInApi: newProducts.length, readdedInApi: readdedProducts.length, deleted, pendingMiss: missArr.length, updated, outCount, priceWarns: priceWarns.length };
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
