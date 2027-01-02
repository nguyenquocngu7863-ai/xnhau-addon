// JavQuick (javquick.com) — port từ lampac Modules/Adult/JavQuick + skill F21.
// Trang HTML qua Cloudflare Worker relay (IP Termux/Vercel bị CF cắt TLS);
// /watch trả "ticket|iv|url" (hoặc v2|ticket|iv|blockSize|chunkSize|numChunks|urlTemplate).
// Media CDN trả mp4 bị mã hoá AES-128-CTR: key ASCII "7ExuG3hz8CGdVZ5s",
// counter = IV ASCII (16 byte) + block counter, reset mỗi blockSize byte.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36';
const HOST = 'https://javquick.com';
const REF = 'https://javquick.com/';
const RELAY_BASE = (process.env.JAVQUICK_RELAY || 'https://xn-relay.nguyenquocngu7863.workers.dev').replace(/\/+$/, '');
const ENC_KEY = Buffer.from('7ExuG3hz8CGdVZ5s', 'ascii');

function relay(url) {
  if (!url || !/^https?:\/\//i.test(url)) return url;
  if (url.startsWith(RELAY_BASE)) return url;
  try {
    const u = new URL(url);
    if (!/javquick\.com$/i.test(u.hostname)) return url;
    return `${RELAY_BASE}/${u.hostname}${u.pathname}${u.search}`;
  } catch { return url; }
}

function rawGet(url, headers, timeout = 20000, redirect = 'follow', maxHops = 5) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const go = (u, hops) => {
      let parsed;
      try { parsed = new URL(u); } catch { return finish({ status: 0, text: '', url: u, headers: {} }); }
      const lib = parsed.protocol === 'http:' ? http : https;
      const req = lib.request({
        hostname: parsed.hostname, port: parsed.port || undefined,
        path: parsed.pathname + parsed.search, method: 'GET', headers,
        servername: parsed.hostname, timeout
      }, (res) => {
        if (redirect === 'follow' && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < maxHops) {
          res.resume();
          return go(new URL(res.headers.location, u).toString(), hops + 1);
        }
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => finish({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), buf: Buffer.concat(chunks), url: u, headers: res.headers }));
      });
      req.on('timeout', () => { req.destroy(); finish({ status: 0, text: '', url: u, headers: {} }); });
      req.on('error', () => finish({ status: 0, text: '', url: u, headers: {} }));
      req.end();
    };
    go(url, 0);
  });
}

function headers(cookie) {
  const h = { 'User-Agent': UA, 'Accept': 'text/html,*/*', 'Referer': REF };
  if (cookie) h['Cookie'] = cookie;
  return h;
}

async function fetchHtml(url, marker = '', tries = 2, timeout = 15000, cookie = '') {
  const urls = [relay(url), url];
  for (let i = 0; i < tries; i++) {
    for (const u of urls) {
      try {
        const r = await fetch(u, { headers: headers(cookie), signal: AbortSignal.timeout(timeout) });
        if (r.status === 200) {
          const t = await r.text();
          if (t && (!marker || t.includes(marker))) return t;
        }
      } catch {}
      const r = await rawGet(u, { ...headers(cookie), 'Connection': 'close' }, timeout);
      if (r.status === 200 && r.text && (!marker || r.text.includes(marker))) return r.text;
    }
    if (i < tries - 1) await new Promise(r => setTimeout(r, 250));
  }
  return null;
}

function htmlDecode(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
}

function posterOf(html) {
  const m = html.match(/data-srcset="(https?:\/\/[^"\s]+)"/) || html.match(/<img[^>]+src="(https?:\/\/[^"]+)"/);
  return m ? relay(htmlDecode(m[1])) : null;
}

export function buildUri({ search, category, page = 1 } = {}) {
  if (search) return `${HOST}/search?q=${encodeURIComponent(search.trim())}${page > 1 ? '&page=' + page : ''}`;
  if (category) {
    const p = String(category).replace(/^\/+|\/+$/g, '');
    const path = p.startsWith('genre/') ? '/genres/' + p.slice(6) : p.startsWith('maker/') ? '/maker/' + p.slice(6) : '/' + p;
    return HOST + path + (page > 1 ? '?page=' + page : '');
  }
  return HOST + '/' + (page > 1 ? '?page=' + page : '');
}

export function idOf(href) {
  try {
    const m = new URL(href, HOST).pathname.match(/^\/movie\/([^/]+)\/([^/]+)/);
    if (m) return 'jq:' + m[1] + '/' + m[2];
  } catch {}
  return 'jq:' + href;
}

function detailUrlOf(id) {
  const gid = id.startsWith('jq:') ? id.slice(3) : id;
  return /^https?:\/\//i.test(gid) ? gid.replace(/\/+$/, '') : `${HOST}/movie/${gid}`;
}

export async function catalog({ search, category, page = 1, cookie = '' } = {}) {
  const html = await fetchHtml(buildUri({ search, category, page }), '<article', 2, 15000, cookie);
  if (!html) return [];
  const metas = [], seen = new Set();
  const rx = /<article[^>]*>([\s\S]*?)<\/article>/gi;
  let m;
  while ((m = rx.exec(html))) {
    const b = m[1];
    const hm = b.match(/href="(\/movie\/[^"]+)"/);
    if (!hm) continue;
    const href = HOST + hm[1];
    if (seen.has(href)) continue;
    seen.add(href);
    const tm = b.match(/<h[23][^>]*\btitle="([^"]{3,400})"/);
    if (!tm) continue;
    metas.push({
      id: idOf(href), type: 'movie', name: htmlDecode(tm[1].trim()),
      poster: posterOf(b), posterShape: 'landscape', description: ''
    });
  }
  return metas;
}

export async function genres() {
  const html = await fetchHtml(`${HOST}/genres`, '/genres/', 2, 15000);
  if (!html) return [];
  const out = [], seen = new Set();
  for (const m of html.matchAll(/href="(\/genres\/([^/"\s]+)\/([^/"\s]+))"[^>]*>\s*([^<]{1,60})</gi)) {
    const key = m[2];
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ slug: 'genre/' + m[2] + '/' + m[3], name: htmlDecode(m[4].trim()) });
  }
  return out;
}

export async function meta(id, cookie = '') {
  const html = await fetchHtml(detailUrlOf(id), 'video-source-list', 2, 15000, cookie);
  if (!html) return null;
  const tm = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  const name = tm ? htmlDecode(tm[1].replace(/\|?\s*JAV Quick\s*$/i, '').trim()) : id;
  const genres = [];
  for (const m of html.matchAll(/href="\/genres\/[^/]+\/[^/]+"[^>]*>([^<]{1,60})</gi)) {
    const g = htmlDecode(m[1].trim());
    if (g && !genres.includes(g)) genres.push(g);
  }
  const maker = html.match(/href="\/maker\/[^/]+\/[^/]+"[^>]*>([^<]{1,60})</i);
  return {
    id: id.startsWith('jq:') ? id : idOf(detailUrlOf(id)),
    type: 'movie', name, poster: posterOf(html), posterShape: 'landscape',
    description: '', genres, cast: maker ? [htmlDecode(maker[1].trim())] : []
  };
}

function parseWatch(body) {
  const s = String(body || '').trim();
  if (!s) return null;
  if (s.startsWith('http://') || s.startsWith('https://')) {
    return { urls: [s], iv: null, ticket: null, blockSize: 6291456, chunkSize: 0, numChunks: 0, urlTemplate: null };
  }
  if (s.startsWith('v2|')) {
    const p = s.split('|').map(x => x.trim());
    return {
      ticket: p[1] || null, iv: p[2] || null,
      blockSize: parseInt(p[3], 10) || 6291456,
      chunkSize: parseInt(p[4], 10) || 0,
      numChunks: parseInt(p[5], 10) || 0,
      urlTemplate: p.slice(6).join('|').trim() || null,
      urls: p.slice(6).filter(x => /^https?:\/\//i.test(x))
    };
  }
  const p = s.split('|').map(x => x.trim()).filter(Boolean);
  const at = p.findIndex(x => /^https?:\/\//i.test(x));
  if (at < 0) return null;
  const pre = p.slice(0, at);
  const urls = p.slice(at);
  return {
    ticket: pre.length >= 2 ? pre[0] : null,
    iv: pre.length >= 2 ? pre[1] : (pre[0] || null),
    urls, blockSize: 6291456, chunkSize: 0, numChunks: 0, urlTemplate: null
  };
}

function stripTags(s) {
  return htmlDecode(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// Markup detail mới (2027-01): 1 block video-format, tab chất lượng (role="tab": HD /
// FullHD / Uncensored) + nút part (a.video-source-btn, data-source-btn="part-N").
// Tab/part đang chọn có href="#" (data-id của trang hiện tại); cái khác href="?type=...&p=N".
function parsePageSources(html, pageUrl) {
  const i = html.indexOf('video-source-list');
  if (i < 0) return { sources: [], otherTabs: [] };
  const end = html.indexOf('favorite-movie-btn', i);
  const seg = html.slice(i, end > i ? end : i + 20000);
  const abs = (h) => {
    if (!h || h === '#') return pageUrl;
    const v = htmlDecode(h);
    return /^https?:\/\//i.test(v) ? v : HOST + v;
  };
  const tabs = [];
  const btns = [];
  for (const m of seg.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = m[1];
    const hm = attrs.match(/\bhref="([^"]*)"/i);
    const href = hm ? hm[1] : '';
    if (/role="tab"/i.test(attrs)) {
      const fmt = stripTags(m[2]);
      if (fmt) tabs.push({ fmt, href });
    } else if (/video-source-btn/i.test(attrs)) {
      const ds = (attrs.match(/data-source-btn="([^"]*)"/i) || [])[1] || '';
      const label = stripTags(m[2]);
      const p = parseInt((ds.match(/(\d+)/) || [])[1] || (label.match(/(\d+)/) || [])[1] || '1', 10) || 1;
      btns.push({ p, href });
    }
  }
  const active = tabs.find(t => !t.href || t.href === '#') || tabs[0] || { fmt: 'HD', href: '#' };
  const fmt = active.fmt || 'HD';
  const sources = [];
  if (btns.length) {
    for (const b of btns) sources.push({ fmt, p: b.p, href: abs(b.href) });
  } else if (/id="video-player"[^>]*data-id="([^"]+)"/.test(html)) {
    sources.push({ fmt, p: 1, href: pageUrl });
  }
  const otherTabs = tabs
    .filter(t => t !== active && t.href && t.href !== '#')
    .map(t => abs(t.href));
  return { sources, otherTabs };
}

export async function streams(id, cookie = '') {
  return await resolveStreams(id, cookie);
}

// Resolve tất cả part: mỗi part (type/p) có data-id riêng trong detail HTML.
export async function resolveStreams(id, cookie = '') {
  const detail = detailUrlOf(id);
  const html = await fetchHtml(detail, 'video-source-list', 2, 15000, cookie);
  if (!html) return [];
  const pages = new Map([[detail, html]]);
  const list = [];
  const seen = new Set();
  const addFromPage = (pageHtml, pageUrl) => {
    const { sources, otherTabs } = parsePageSources(pageHtml, pageUrl);
    for (const s of sources) {
      const key = `${s.fmt}|${s.p}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(s);
    }
    return otherTabs;
  };
  const otherTabs = addFromPage(html, detail);
  // Các tab format khác (FullHD / Uncensored) không nằm trong trang mặc định → mở 1 trang mỗi tab.
  for (const u of otherTabs.slice(0, 4)) {
    if (list.length >= 12) break;
    const p = await fetchHtml(u, 'video-source-list', 1, 12000, cookie);
    if (p) {
      pages.set(u, p);
      addFromPage(p, u);
    }
  }
  if (!list.length) return [];
  const out = [];
  await Promise.all(list.slice(0, 12).map(async (s) => {
    try {
      const page = pages.get(s.href) || await fetchHtml(s.href, 'video-source-list', 1, 12000, cookie);
      if (!page) return;
      const dm = page.match(/id="video-player"[^>]*data-id="([^"]+)"/);
      if (!dm || !dm[1]) return;
      const r = await rawGet(relay(`${HOST}/watch?token=${encodeURIComponent(dm[1])}`),
        { 'User-Agent': UA, 'Accept': '*/*', 'Referer': s.href, ...(cookie ? { 'Cookie': cookie } : {}) }, 12000);
      if (r.status !== 200) return;
      const w = parseWatch(r.text);
      if (!w || !w.urls.length) return;
      const title = `${s.fmt} P${s.p}`;
      if (w.iv) {
        out.push({ title, encrypted: true, iv: w.iv, ticket: w.ticket, urls: w.urls,
          blockSize: w.blockSize, chunkSize: w.chunkSize, numChunks: w.numChunks, urlTemplate: w.urlTemplate });
      } else out.push({ title, encrypted: false, url: w.urls[0] });
    } catch {}
  }));
  return out;
}

// ===== AES-128-CTR proxy (/jqp) =====
// Client nhận URL /jqp?u=<cdn>&iv=<ascii>&b=<blockSize>&s=<chunkSize>&n=<numChunks>&t=<urlTemplate>
// Mỗi requestRange(offset, len): tính chunk index, giải mã đúng đoạn bằng counter =
// IV + offset/blockSize (reset mỗi blockSize), trả plaintext mp4 hỗ trợ Range.
function ctrFor(iv, blockIndex) {
  const b = Buffer.from(iv, 'ascii');
  if (b.length !== 16) return null;
  const ctr = Buffer.alloc(16);
  ctr.set(b);
  let n = BigInt(blockIndex);
  for (let i = 15; i >= 0 && n > 0n; i--) {
    const sum = BigInt(ctr[i]) + (n & 255n);
    ctr[i] = Number(sum & 255n);
    n = (n >> 8n) + (sum >> 8n);
  }
  return ctr;
}

function aesCtrSlice(cipher, iv, blockSize, fileOffset) {
  const base = Math.floor(fileOffset / blockSize) * blockSize;
  const ctr = ctrFor(iv, Math.floor(base / 16));
  if (!ctr) return null;
  const d = crypto.createDecipheriv('aes-128-ctr', ENC_KEY, ctr);
  d.setAutoPadding(false);
  return Buffer.concat([d.update(cipher), d.final()]);
}

function upstreamRange(url, range, timeout = 20000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const go = (u, hops) => {
      let p;
      try { p = new URL(u); } catch { return finish(null); }
      const lib = p.protocol === 'http:' ? http : https;
      const req = lib.request({
        hostname: p.hostname, port: p.port || undefined,
        path: p.pathname + p.search, method: 'GET',
        headers: { 'User-Agent': UA, 'Accept': '*/*', 'Referer': REF, 'Range': range },
        servername: p.hostname, timeout
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 4) {
          res.resume();
          return go(new URL(res.headers.location, u).toString(), hops + 1);
        }
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => finish({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks), url: u }));
      });
      req.on('timeout', () => { req.destroy(); finish(null); });
      req.on('error', () => finish(null));
      req.end();
    };
    go(url, 0);
  });
}

export async function handleJqp(req, res, url) {
  const target = url.searchParams.get('u');
  const iv = url.searchParams.get('iv') || '';
  const bs = parseInt(url.searchParams.get('b') || '6291456', 10) || 6291456;
  const cs = parseInt(url.searchParams.get('s') || '0', 10) || 0;
  const nc = parseInt(url.searchParams.get('n') || '0', 10) || 0;
  const tpl = url.searchParams.get('t') || '';
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!target || !/^https?:\/\//i.test(target) || !iv) { res.statusCode = 400; return res.end('bad url'); }

  const range = req.headers['range'] || 'bytes=0-';
  const rm = range.match(/bytes=(\d+)-(\d*)/);
  const start = rm ? parseInt(rm[1], 10) : 0;
  const endReq = rm && rm[2] ? parseInt(rm[2], 10) : null;

  let chunkUrl = target, chunkIdx = 0, localStart = start, buf = null, total = null;
  if (tpl && cs > 0) {
    chunkIdx = Math.floor(start / cs);
    localStart = start - chunkIdx * cs;
    chunkUrl = tpl.replace('{chunk}', String(chunkIdx));
  }
  const up = await upstreamRange(chunkUrl, tpl ? 'bytes=0-' : range, 20000);
  if (!up || (up.status !== 200 && up.status !== 206)) {
    res.statusCode = 502;
    return res.end('upstream ' + (up ? up.status : 0));
  }
  let sourceStart = 0;
  const cr = up.headers['content-range'];
  if (cr) {
    const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/);
    if (m) {
      sourceStart = parseInt(m[1], 10);
      if (m[3] !== '*') total = parseInt(m[3], 10);
    }
  }
  if (tpl && cs > 0 && nc > 0) total = nc * cs;
  else if (!total && up.headers['content-length']) total = sourceStart + parseInt(up.headers['content-length'], 10);

  const wantEnd = endReq !== null ? endReq : (total !== null && !tpl ? total - 1 : Math.min(localStart + 1024 * 1024 - 1, up.buf.length - 1));
  const from = Math.max(0, localStart - sourceStart);
  const localEnd = Math.min(wantEnd - (start - localStart), up.buf.length - 1);
  const slice = up.buf.subarray(from, localEnd + 1);
  const plain = aesCtrSlice(slice, iv, bs, chunkIdx * cs + localStart);
  if (!plain) { res.statusCode = 500; return res.end('bad iv'); }

  const fileStart = start, fileEnd = start + plain.length - 1;
  res.statusCode = 206;
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Range', `bytes ${fileStart}-${fileEnd}/${total ?? '*'}`);
  res.setHeader('Content-Length', String(plain.length));
  res.setHeader('Cache-Control', 'no-store');
  res.end(plain);
}
