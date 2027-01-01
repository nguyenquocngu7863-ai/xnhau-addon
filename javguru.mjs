// JavGuru scraper — port từ lampac Modules/Adult/JavGuru (Service.cs).
// Nguồn: jav.guru (Cloudflare chặn IP data-center → fetch qua CF relay worker).
// Chrome headless (Cloudflare Browser Run /script) cho server JuicyCodes (VI/AV) & VO (voe.sx).
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36';
const HOST = 'https://jav.guru';
const REF = 'https://jav.guru/';

// Relay worker egress Cloudflare (cùng worker cf-relay của lampac; host jav.guru trong ALLOW).
const RELAY_BASE = (process.env.JAVGURU_RELAY || 'https://xn-relay.nguyenquocngu7863.workers.dev').replace(/\/+$/, '');

export function relay(url) {
  if (!url || !/^https?:\/\//i.test(url)) return url;
  if (url.startsWith(RELAY_BASE)) return url;
  try {
    const u = new URL(url);
    if (!u.hostname.endsWith('jav.guru')) return url; // chỉ relay host jav.guru
    return `${RELAY_BASE}/${u.hostname}${u.pathname}${u.search}`;
  } catch { return url; }
}

// URL media CDN: host nào relay được thì đi qua worker kèm __rw=1 (playlist + segment
// đều về worker; IP data-center/Vercel bị CDN 403 nên bắt buộc qua relay).
export function cdnUrl(url, { rw = true } = {}) {
  if (!url || !/^https?:\/\//i.test(url)) return url;
  if (url.startsWith(RELAY_BASE)) return url;
  try {
    const u = new URL(url);
    return `${RELAY_BASE}/${u.hostname}${u.pathname}${u.search}${rw ? (u.search ? '&' : '?') + '__rw=1' : ''}`;
  } catch { return url; }
}

// Ghi chú: Node fetch (undici) tự thêm `Accept-Language: *` → CDN JavGuru (maxstream,
// tnmr) trả 403. Dùng node:https với header tường minh để tránh header lạ đó.
import http from 'node:http';
import https from 'node:https';

function rawGet(url, headers, timeout, redirect = 'follow', maxHops = 5) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const go = (u, hops) => {
      let parsed;
      try { parsed = new URL(u); } catch { return finish({ status: 0, text: '', url: u, headers: new Map() }); }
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
        res.on('end', () => finish({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), url: u, headers: res.headers }));
      });
      req.on('timeout', () => { req.destroy(); finish({ status: 0, text: '', url: u, headers: {} }); });
      req.on('error', () => finish({ status: 0, text: '', url: u, headers: {} }));
      req.end();
    };
    go(url, 0);
  });
}

async function curlGet(url, { referer = REF, timeout = 15000, redirect = 'follow', headers = {} } = {}) {
  const h = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Connection': 'close',
    ...headers
  };
  if (referer) h['Referer'] = referer;
  const r = await rawGet(url, h, timeout, redirect);
  return { status: r.status, text: r.text, url: r.url, headers: { get: (k) => r.headers && r.headers[String(k).toLowerCase()] || null } };
}

// GET có retry (JavGuru gateway hay trả 520 hoặc rỗng).
export async function fetchHtml(url, marker = '', tries = 3, timeout = 8000) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await curlGet(url, { timeout });
      if (r.status === 200 && r.text && (!marker || r.text.includes(marker))) return r.text;
    } catch (e) {}
    if (i < tries - 1) await new Promise(r => setTimeout(r, 300 * (i + 1)));
  }
  return null;
}

// ---------- list / taxonomy ----------

export function normalizeSort(sort) {
  const s = String(sort || '').trim().toLowerCase();
  return ['views', 'likes', 'title'].includes(s) ? s : null;
}

export function buildUri({ search, category, page = 1, sort = null } = {}) {
  const so = sort ? 'orderby=' + sort : '';
  if (search) {
    const q = '?s=' + encodeURIComponent(search.trim()) + (page > 1 ? '&paged=' + page : '') + (so ? '&' + so : '');
    return HOST + '/' + q;
  }
  const sq = so ? '?' + so : '';
  let path;
  if (category) {
    if (/^https?:\/\//i.test(category)) return normalizePageUrl(category, page) + sq;
    path = '/' + String(category).trim().replace(/^\/+|\/+$/g, '') + '/';
  } else path = '/';
  if (page > 1) path = path.replace(/\/+$/, '') + '/page/' + page + '/';
  return HOST + path + sq;
}

export function normalizePageUrl(url, page = 1) {
  if (!url) return HOST + '/';
  let u = String(url).trim();
  if (u.startsWith('//')) u = 'https:' + u;
  if (!/^https?:\/\//i.test(u)) u = HOST + (u.startsWith('/') ? u : '/' + u);
  u = u.replace(/\/+$/, '');
  if (page > 1) {
    u = u.replace(/\/page\/\d+$/i, '');
    u += '/page/' + page;
  }
  return u + '/';
}

export function parseList(html) {
  const out = [];
  const seen = new Set();
  if (!html) return out;
  for (const raw of html.split('<div class="inside-article">')) {
    if (raw.length < 200) continue;
    const block = raw.slice(0, 6000);
    const hm = block.match(/<a href="(https:\/\/jav\.guru\/\d{4,}\/[a-z0-9\-]+[^"]*)"/i);
    if (!hm) continue;
    const href = normalizePageUrl(hm[1]);
    if (seen.has(href)) continue;
    seen.add(href);
    let name = '';
    const tm = block.match(/<a href="https:\/\/jav\.guru\/[^"]+" title="([^"]{4,400})"/i);
    if (tm) name = htmlDecode(tm[1].trim());
    if (!name) {
      const im = block.match(/<img[^>]+alt="([^"]{4,400})"/i);
      if (im) name = htmlDecode(im[1].trim());
    }
    if (!name) continue;
    const pm = block.match(/<img[^>]+src="(https?:\/\/[^"]+)"/i);
    const poster = pm ? pm[1] : '';
    // slug id = path /1094097/slug/
    const mm = href.match(/jav\.guru\/(\d{4,})\/([a-z0-9\-]+)\/?$/i);
    const id = mm ? mm[1] + '/' + mm[2] : href;
    out.push({ id, href, name, poster });
  }
  return out;
}

function htmlDecode(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
}

// detail page → servers [{label, gateway, pageUrl, kind}]
export function parseServers(html, detailUrl = '') {
  const out = [];
  if (!html) return out;
  const seen = new Set();
  const rx = /data-localize="([a-z0-9]+)"[^>]*>\s*([^<]{2,20})<\/a>/gi;
  let m;
  while ((m = rx.exec(html))) {
    const token = m[1], label = htmlDecode(m[2].trim());
    const page = varIframeUrl(html, token);
    if (!page || !/^https?:\/\//i.test(page)) continue;
    const gw = gatewayUrl(page);
    if (!gw || seen.has(gw)) continue;
    seen.add(gw);
    out.push({ label, pageUrl: page, gateway: gw, kind: serverKind(gw) });
  }
  return out.sort((a, b) => priority(a.label) - priority(b.label));
}

function varIframeUrl(html, token) {
  const at = html.indexOf('var ' + token + ' =');
  if (at < 0) return null;
  const end = html.indexOf('};', at);
  if (end < 0) return null;
  const block = html.slice(at, end + 2);
  const m = block.match(/"iframe_url"\s*:\s*"([A-Za-z0-9+/=]+)"/);
  if (!m) return null;
  try { return Buffer.from(m[1], 'base64').toString('utf8').trim(); } catch { return null; }
}

// iframe_url: https://jav.guru/searcho/?<xxxx>d=<token>&bg=... → gateway ?<x>r=<reverse(token)>
export function gatewayUrl(iframeUrl) {
  const m = String(iframeUrl || '').match(/[?&]([a-z])d=([0-9a-z]+)/i);
  if (!m) return null;
  const rtype = m[1].toLowerCase();
  const rev = m[2].split('').reverse().join('');
  const path = iframeUrl.split('?')[0];
  return `${path}?${rtype}r=${rev}`;
}

function priority(label) {
  const l = label.toUpperCase();
  if (l.includes('SB')) return 0;
  if (l.includes('DD')) return 1;
  if (l.includes('LU')) return 2;
  if (l.includes('TV')) return 3;
  if (l.includes('JK')) return 4;
  return 5;
}

function serverKind(gateway) {
  if (!gateway) return '';
  if (/[?&][gc][dr]=[0-9a-z]+/i.test(gateway)) return 'hls'; // JuicyCodes
  if (/[?&]t[dr]=[0-9a-z]+/i.test(gateway)) return 'hls';   // VO
  if (/[?&]h[dr]=[0-9a-z]+/i.test(gateway)) return 'mp4';   // DoodStream
  if (/[?&][oex]r=[0-9a-z]+/i.test(gateway)) return 'hls';
  return '';
}

export function parseServersKinds(servers) {
  return servers;
}

// ---------- stream resolution ----------

export function unpack(html) {
  if (!html) return null;
  const m = html.match(/eval\(function\(p,a,c,k,e,d\)\{[^}]*\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)\)\)/i);
  if (!m) return null;
  let p = m[1];
  const a = parseInt(m[2], 10), c = parseInt(m[3], 10), k = m[4].split('|');
  if (!a || !c) return null;
  for (let i = c - 1; i >= 0; i--) {
    if (i >= k.length || !k[i]) continue;
    const tok = toBase(i, a);
    p = p.replace(new RegExp('\\b' + tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g'), () => k[i]);
  }
  return p;
}

function toBase(v, b) {
  if (v === 0) return '0';
  let out = '';
  while (v > 0) {
    const d = v % b;
    out = (d < 10 ? String.fromCharCode(48 + d) : String.fromCharCode(87 + d)) + out;
    v = Math.floor(v / b);
  }
  return out;
}

export function playerJsFile(html) {
  const src = unpack(html) ?? html;
  if (!src) return null;
  let m = src.match(/file\s*:\s*["'](https?:\/\/[^"']+?\.m3u8[^"']*)["']/i);
  if (m) return htmlDecode(m[1]);
  m = src.match(/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i);
  return m ? htmlDecode(m[0]) : null;
}

export function streamUrls(html) {
  const urls = [];
  const seen = new Set();
  const add = u => {
    u = htmlDecode(String(u || '').trim());
    if (u.startsWith('//')) u = 'https:' + u;
    if (/^https?:\/\//i.test(u) && !seen.has(u)) { seen.add(u); urls.push(u); }
  };
  if (!html) return urls;
  let m;
  const rx = /data-hash="(https?:\/\/[^"]+)"/gi;
  while ((m = rx.exec(html))) add(m[1]);
  if (!urls.length) {
    const rx2 = /(https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*)/gi;
    while ((m = rx2.exec(html))) add(m[1]);
  }
  if (!urls.length) {
    const mp4 = html.match(/urlPlay\s*=\s*'([^']+\.(?:mp4|m4v))'/i);
    if (mp4) add(mp4[1]);
  }
  urls.sort((x, y) => {
    const sx = x.includes('master') ? 0 : 1, sy = y.includes('master') ? 0 : 1;
    if (sx !== sy) return sx - sy;
    return y.localeCompare(x);
  });
  return urls;
}

function isDeadPlayer(html) {
  return !!html && (/Video Unavailable/i.test(html) || /do not exist/i.test(html));
}

// DoodStream: embed → pass_md5 → direct mp4 (cần Referer embed).
// DoodStream (Cloudflare) chặn fingerprint Node TLS → 403/301 loop; gọi curl binary.
import { execFileSync } from 'node:child_process';
let curlMissing = false;
function curlText(url, headers = {}, timeout = 8) {
  if (curlMissing) return null;
  const args = ['-s', '-m', String(timeout), '-L', '-A', UA, '-w', '\n__STATUS__%{http_code} %{url_effective}'];
  for (const [k, v] of Object.entries(headers)) { if (v) args.push('-H', `${k}: ${v}`); }
  args.push('--', url);
  try {
    const out = execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 16e6 });
    const at = out.lastIndexOf('\n__STATUS__');
    const body = at >= 0 ? out.slice(0, at) : out;
    const meta = at >= 0 ? out.slice(at + 11).trim().split(' ') : ['0', url];
    return { status: parseInt(meta[0], 10) || 0, finalUrl: meta[1] || url, text: body };
  } catch (e) {
    if (e && e.code === 'ENOENT') curlMissing = true; // Vercel runtime không có curl binary
    return null;
  }
}

export async function doodSource(embedUrl, referer = REF, body = null) {
  let html = body, finalUrl = embedUrl;
  if (!html || !html.includes('pass_md5')) {
    const r = curlText(embedUrl, { Referer: referer || REF }, 7);
    if (r) { html = r.text; finalUrl = r.finalUrl || embedUrl; }
    else {
      // Không có curl (Vercel) → thử node:https; egress IP Vercel khác máy nên có thể không bị CF chặn.
      const n = await rawGet(embedUrl, { 'User-Agent': UA, 'Accept': 'text/html', 'Referer': referer || REF }, 7000, 'follow').catch(() => null);
      if (!n || n.status !== 200) return null;
      html = n.text; finalUrl = n.url || embedUrl;
    }
  }
  const m = (html || '').match(/(pass_md5\/[A-Za-z0-9_\-]+\/[A-Za-z0-9]+)/);
  if (!m) return null;
  const at = finalUrl.indexOf('/e/');
  if (at < 8) return null;
  const baseUrl = finalUrl.slice(0, at);
  const pr = curlText(`${baseUrl}/${m[1]}?referer=jav.guru`, { Referer: finalUrl }, 7);
  let src = (pr && pr.text || '').trim();
  if (!src && curlMissing) {
    const n = await rawGet(`${baseUrl}/${m[1]}?referer=jav.guru`, { 'User-Agent': UA, 'Accept': '*/*', 'Referer': finalUrl }, 7000, 'follow').catch(() => null);
    src = (n && n.status === 200 ? n.text : '').trim();
  }
  if (!/^https?:\/\//i.test(src)) return null;
  const token = m[1].split('/').pop();
  const expiry = Date.now();
  return { url: src + (src.includes('?') ? '&' : '?') + `token=${token}&expiry=${expiry}`, referer: baseUrl };
}

// VOE (server VO): embed chứa <script type="application/json"> bị xáo (ROT13 + token + base64 +
// XOR-ish shift -3 + reverse). Giải offline, KHÔNG cần Chrome.
export function decodeVoe(parts) {
  let str = Array.isArray(parts) ? parts.join('') : String(parts || '');
  str = str.replace(/[A-Za-z]/g, c => {
    const k = c.charCodeAt(0);
    return k >= 65 && k <= 90 ? String.fromCharCode((k - 65 + 13) % 26 + 65)
         : k >= 97 && k <= 122 ? String.fromCharCode((k - 97 + 13) % 26 + 97) : c;
  });
  for (const tok of ['@$', '^^', '~@', '%?', '*~', '!!', '#&']) str = str.split(tok).join('_');
  str = str.split('_').join('');
  const b = Buffer.from(str, 'base64').toString('latin1');
  let o = '';
  for (let i = 0; i < b.length; i++) o += String.fromCharCode(b.charCodeAt(i) - 3);
  o = o.split('').reverse().join('');
  try { return JSON.parse(Buffer.from(o, 'base64').toString('utf8')); } catch { return null; }
}

export async function decodeVoEmbed(embedUrl, referer = REF) {
  const html = await fetchHtml(embedUrl, 'application/json', 2, 7000);
  if (!html) return null;
  const m = html.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    const parts = JSON.parse(m[1]);
    const d = decodeVoe(parts);
    if (!d || !d.source) return null;
    return { source: d.source, key: d.key || null, fallbacks: d.fallback || [] };
  } catch { return null; }
}

// Cloudflare Browser Run /script (Chrome thật trên CDN Cloudflare) để giải JuicyCodes/VO.
// Trả { file } hoặc { error }.
export async function chromeResolve(pageUrl, referer = REF, mode = 'jc') {
  const account = process.env.CF_ACCOUNT_ID;
  const token = process.env.CF_API_TOKEN;
  if (!account || !token) return { error: 'missing CF_ACCOUNT_ID/CF_API_TOKEN' };
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/browser-run/script`;
  const code = mode === 'vo'
    ? `async ({ page }) => {
        let got = null;
        page.on('request', req => { const u = req.url(); if (!got && /\\.(m3u8|mp4)(\\?|$)/i.test(u) && !/ads|ima3|doubleclick/i.test(u)) got = u; });
        await page.goto(${JSON.stringify(pageUrl)}, { waitUntil: 'domcontentloaded', timeout: 20000 });
        let file = null;
        for (let i = 0; i < 10; i++) {
          try {
            file = await page.evaluate(() => {
              try {
                var p = jwplayer('a'); var pl = p && p.getPlaylist ? p.getPlaylist() : null;
                var s = pl && pl[0] && pl[0].sources ? pl[0].sources : null;
                return (s && s[0] && s[0].file) ? s[0].file : null;
              } catch (e) { return null; }
            });
          } catch (e) {}
          if (file || got) break;
          await new Promise(r => setTimeout(r, 700));
        }
        return { file: file || got || null };
      }`
    : `async ({ page }) => {
        let got = null;
        page.on('request', req => { const u = req.url(); if (!got && /\\.(m3u8|mp4)(\\?|$)/i.test(u) && !/ads|ima3|doubleclick/i.test(u)) got = u; });
        await page.goto(${JSON.stringify(pageUrl)}, { waitUntil: 'domcontentloaded', timeout: 20000 });
        let file = null;
        for (let i = 0; i < 10; i++) {
          try {
            file = await page.evaluate(() => {
              var ids = ['jc-player', 'a', 'player'];
              for (var n = 0; n < ids.length; n++) {
                try {
                  var p = jwplayer(ids[n]);
                  var cfg = p && p.getConfig ? p.getConfig() : null;
                  var s = cfg && cfg.sources ? cfg.sources : null;
                  if (s && s.file) return s.file;
                  var pl = p && p.getPlaylist ? p.getPlaylist() : null;
                  var s2 = pl && pl[0] && pl[0].sources ? pl[0].sources : null;
                  if (s2 && s2[0] && s2[0].file) return s2[0].file;
                } catch (e) {}
              }
              return null;
            });
          } catch (e) {}
          if (file || got) break;
          await new Promise(r => setTimeout(r, 700));
        }
        return { file: file || got || null };
      }`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, library: 'playwright', timeout: 30000 }),
      signal: AbortSignal.timeout(45000)
    });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || !j.success) return { error: 'chrome http ' + res.status + ' ' + (j && j.errors && j.errors[0] && j.errors[0].message || '') };
    const file = j.result && j.result.file;
    return file ? { file } : { error: 'chrome no file' };
  } catch (e) { return { error: 'chrome ex ' + e.message }; }
}

// Resolve streams cho 1 server (gateway, label, kind).
// Kết quả: [{ url, label, referer }] (đã tách variant nếu master 2 level).
// Resolve xong vẫn phải chơi được từ máy client: playlist (master → variant → segment
// đầu tiên) phải trả 200. 200 trực tiếp = client tự tải; 200 qua relay = client tải qua worker.
async function fetchOk(url, ref = null, timeout = 4500) {
  const h = { 'User-Agent': UA, Accept: '*/*', Connection: 'close' };
  if (ref) h['Referer'] = ref;
  const r = await rawGet(url, h, timeout, 'follow');
  return r.status === 200 ? r.text : null;
}

// Segment đầu tiên tải được: GET Range 0-1023 (nhanh, không tải cả MB).
async function segOk(url, ref = null, timeout = 4500) {
  const h = { 'User-Agent': UA, Accept: '*/*', Range: 'bytes=0-1023', Connection: 'close' };
  if (ref) h['Referer'] = ref;
  const r = await rawGet(url, h, timeout, 'follow');
  return r.status === 200 || r.status === 206;
}

async function playlistUsable(url, ref = null) {
  // JK/maxstream: CDN chặn IP Vercel, thử relay __rw=1 ngay (cùng egress CF đã verify
  // master→variant→segment 206), timeout 7s thay vì 4.5s để không rơi khỏi deadline.
  const isJk = /maxstream\.org|\/hls2\//i.test(url);
  const tryUrl = isJk ? cdnUrl(url) : url;
  const refTry = isJk ? (ref || 'https://maxstream.org/') : ref;
  const to = isJk ? 7000 : 4500;
  const t = await fetchOk(tryUrl, refTry, to);
  if (!t || !t.includes('#EXT')) return false;
  const dir = tryUrl.slice(0, tryUrl.lastIndexOf('/') + 1);
  const m = t.match(/#EXT-X-STREAM-INF:[^\r\n]*\r?\n\s*(\S+)/i);
  if (m) {
    let sub = m[1].trim();
    if (!/^https?:\/\//i.test(sub)) sub = dir + sub.replace(/^\/+/, '');
    const st = await fetchOk(sub, refTry, to);
    if (!st || !st.includes('#EXT')) return false;
    const seg = firstSegment(st);
    if (seg) {
      let su = seg;
      if (!/^https?:\/\//i.test(su)) su = sub.slice(0, sub.lastIndexOf('/') + 1) + su.replace(/^\/+/, '');
      if (!(await segOk(su, refTry, to))) return false;
    }
    return true;
  }
  const seg = firstSegment(t);
  if (seg) {
    let su = seg;
    if (!/^https?:\/\//i.test(su)) su = dir + su.replace(/^\/+/, '');
    if (!(await segOk(su, refTry, to))) return false;
  }
  return true;
}

function firstSegment(playlist) {
  for (const line of playlist.split(/\r?\n/)) {
    const l = line.trim();
    if (l && !l.startsWith('#')) return l;
  }
  return null;
}

export async function resolveServer(server, { useChrome = true } = {}) {
  const label = server.label || '';
  const lb = label.toUpperCase();
  const isVo = lb.includes('VO');
  const isDd = lb.includes('DD');
  const isSb = lb.includes('SB');
  const isJk = lb.includes('JK');
  // JK (maxstream) cần Referer maxstream.org; LU cũng nhận referer này. SB (StreamHG) bỏ
  // Referer (gửi jav.guru thì CDN 429/403). Đây chính là header app player không gửi được.
  const srvRef = isJk ? 'https://maxstream.org/' : (lb.includes('LU') ? 'https://maxstream.org/' : null);
  const mediaRef = srvRef;

  if (isDd) {
    // gateway 302 → embed `<mirror>/e/<id>` (host đổi theo lần). Dùng relay __nf=1 để tự
    // đọc Location — follow qua worker sẽ mất host embed.
    const hop = await curlGet(relay(server.gateway) + (relay(server.gateway).includes('?') ? '&' : '?') + '__nf=1', { referer: REF, timeout: 6000, redirect: 'manual' });
    const loc = hop.headers.get('location') || '';
    const embed = /^https?:\/\//i.test(loc) ? loc : (hop.url || server.gateway);
    if (!/\/e\//.test(embed)) return [];
    const dood = await doodSource(embed, REF, null);
    if (!dood) return [];
    return [{ url: dood.url, label: 'Stream', referer: dood.referer, kind: 'mp4' }];
  }

  if (isVo) {
    // gateway 302 → embed `<mirror>/e/<id>`; embed chứa payload JSON đã xáo → giải offline.
    let embed = '';
    try {
      const r = await curlGet(relay(server.gateway) + '&__nf=1', { referer: REF, timeout: 7000, redirect: 'manual' });
      embed = r.headers.get('location') || '';
    } catch {}
    if (!embed) return [];
    const v = await decodeVoEmbed(embed, REF);
    if (v && v.source) {
      const items = await masterVariantsRaw(v.source, null);
      if (items && items.items.length) {
        const checked = await Promise.all(items.items.map(async (x, i) => ({ x, i, ok: await playlistUsable(x.url, null) })));
        const ok = checked.filter(c => c.ok).sort((a, b) => a.i - b.i);
        if (ok.length) return [ok[0].x];
        return [];
      }
      return [];
    }
    if (!useChrome) return [];
    const r = await chromeResolve(embed, REF, 'vo');
    if (!r.file) return [];
    return [{ url: r.file, label: /\.mp4/i.test(r.file) ? 'MP4' : 'HLS', kind: /\.mp4/i.test(r.file) ? 'mp4' : 'hls' }];
  }

  // Fetch player page (may be 520 / rỗng → retry)
  const player = await fetchHtml(relay(server.gateway), '', isSb ? 2 : 2, 5500);
  if (!player || isDeadPlayer(player)) return [];

  if (player.includes('_juicycodes(')) {
    if (!useChrome) return [];
    const r = await chromeResolve(relay(server.gateway), REF, 'jc');
    if (!r.file) return [];
    return [{ url: r.file, label: /\.mp4/i.test(r.file) ? 'MP4' : 'HLS', kind: /\.mp4/i.test(r.file) ? 'mp4' : 'hls' }];
  }

  if (player.includes("MIRROR = '")) {
    // Vidara: MIRROR = 'https://<mirror>/e/<filecode>' → POST /api/stream
    const mm = player.match(/var\s+MIRROR\s*=\s*'([^']+)'/);
    if (!mm) return [];
    const mirror = mm[1].trim();
    let mu; try { mu = new URL(mirror); } catch { return []; }
    const origin = mu.origin;
    const filecode = mu.pathname.replace(/\/+$/, '').split('/').pop();
    if (!filecode) return [];
    try {
      const res = await fetch(origin + '/api/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': UA, 'Referer': mirror, 'Origin': origin },
        body: JSON.stringify({ filecode, device: 'android', codecs: ['av1', 'h265'] }),
        signal: AbortSignal.timeout(12000)
      });
      const txt = await res.text();
      const su = txt.match(/"streaming_url"\s*:\s*"([^"]+)"/);
      if (!su) return [];
      const stream = JSON.parse('"' + su[1] + '"');
      const variants = await masterVariants(stream, origin + '/');
      if (variants.length) return variants;
      return [{ url: stream, label: 'HLS', kind: 'hls' }];
    } catch (e) { return []; }
  }

  const packed = unpack(player);
  let links = [];
  if (isSb && packed) {
    const host = await sbHost(relay(server.gateway));
    links = sbLinks(packed, host);
  }
  if (!links.length) {
    const jsFile = packed ? playerJsFile(packed) : null;
    if (jsFile) links = [jsFile];
  }
  if (!links.length) links = streamUrls(player);
  if (!links.length) return [];

  // Probe từng candidate (song song): variant chất lượng cao trước, rồi tới chính master.
  // Giữ kết quả ĐẦU TIÊN đã verify đủ chuỗi (master→variant→segment 200); không có thì
  // lấy link đầu tiên còn sống (master) để app thử.
  const probed = await Promise.all(links.map(async (cand) => {
    const r = await masterVariantsRaw(cand, mediaRef);
    if (!r || !r.items.length) return null;
    // Thử các variant (cao → thấp) song song: variant nào verify full chuỗi 200 thì lấy.
    const checks = await Promise.all(r.items.map(async (x, i) => ({ x, i, ok: await playlistUsable(x.url, mediaRef) })));
    const okSet = checks.filter(c => c.ok).sort((a, b) => a.i - b.i);
    if (okSet.length) return { usable: true, item: okSet[0].x };
    return { usable: false, item: r.items[0] };
  }));
  const ok = probed.find(p => p && p.usable);
  if (ok) return [ok.item];
  // Không verify được chuỗi phát (CDN 403 theo IP): bỏ hẳn server đó — trả link chết
  // chỉ làm app bấm vào đen màn rồi timeout.
  return [];
}

function sbLinks(src, playerHost) {
  const res = [];
  const m = src.match(/var\s+links\s*=\s*\{([^}]{0,2000})\}/);
  if (!m) return res;
  const kv = {};
  const rx = /"(hls\d)"\s*:\s*"([^"]+)"/g;
  let x;
  while ((x = rx.exec(m[1]))) kv[x[1]] = htmlDecode(x[2].trim());
  for (const k of ['hls4', 'hls3', 'hls2']) {
    let v = kv[k];
    if (!v) continue;
    if (v.startsWith('/') && playerHost) v = playerHost.replace(/\/+$/, '') + v;
    if (/^https?:\/\//i.test(v)) res.push(v);
  }
  return res;
}

async function sbHost(gateway) {
  try {
    const r = await curlGet(gateway, { referer: REF, timeout: 8000, redirect: 'manual' });
    const loc = r.headers.get('location');
    if (!loc) return null;
    return new URL(loc.startsWith('http') ? loc : 'https:' + loc).origin;
  } catch { return null; }
}

// Trả { items, viaRelay } — items = variant (hoặc chính master nếu media playlist 1 level).
async function masterVariantsRaw(master, referer = REF, max = 3) {
  let url = master, viaRelay = false;
  // JK/maxstream: IP Vercel bị CDN chặn/làm chậm → đi thẳng relay __rw=1 (kèm __rw
  // để mọi URI trong playlist, kể cả EXT-X-KEY, cũng đi qua relay).
  if (/maxstream\.org|\/hls2\//i.test(master)) {
    url = cdnUrl(master); viaRelay = true;
  }
  let r = await curlGet(url, { referer, timeout: 6000 }).catch(() => null);
  if (!r || !(r.status === 200 && r.text && r.text.includes('#EXT'))) {
    const alt = viaRelay ? master : cdnUrl(master);
    r = await curlGet(alt, { referer, timeout: 6000 }).catch(() => null);
    url = alt; viaRelay = !viaRelay;
  }
  if (!r || r.status !== 200 || !r.text || !r.text.includes('#EXT')) return null;
  const found = [];
  const rx = /#EXT-X-STREAM-INF:([^\r\n]*)\r?\n\s*(\S+)/gi;
  let m;
  const dir = master.slice(0, master.lastIndexOf('/') + 1);
  while ((m = rx.exec(r.text))) {
    const px = m[1].match(/RESOLUTION=\d+x(\d+)/i);
    let u = m[2].trim();
    if (!/^https?:\/\//i.test(u)) u = dir + u.replace(/^\/+/, '');
    found.push({ px: px ? parseInt(px[1], 10) : 0, url: u });
  }
  if (!found.length) return { items: [{ url, label: 'HLS', kind: 'hls' }], viaRelay };
  const items = found.sort((a, b) => b.px - a.px).slice(0, max)
    .map(x => ({ url: viaRelay ? cdnUrl(x.url) : x.url, label: x.px ? x.px + 'p' : 'HLS', kind: 'hls' }));
  return { items, viaRelay };
}

export async function masterVariants(master, referer = REF, max = 3) {
  const r = await masterVariantsRaw(master, referer, max);
  return r ? r.items : [];
}

export async function getDetail(id) {
  // id = "1094097/slug"
  const url = /^https?:\/\//i.test(id) ? id : `${HOST}/${id}/`;
  const html = await fetchHtml(relay(normalizePageUrl(url)), 'wp-btn-iframe', 4, 8000);
  return { html, url };
}



// Tags/categories từ trang detail JavGuru: <a href="https://jav.guru/category/xxx/">Name</a> và /tag/xxx/
export function parseTags(html) {
  const cats = [], tags = [], seen = new Set();
  if (!html) return { cats, tags };
  const rx = /href="https:\/\/jav\.guru\/(category|tag)\/([^"\/]+)\/"\s*[^>]*>([^<]{1,60})</gi;
  let m;
  while ((m = rx.exec(html))) {
    const kind = m[1].toLowerCase(), slug = m[2], name = htmlDecode(m[3].trim());
    const key = kind + '/' + slug;
    if (seen.has(key) || !name) continue;
    seen.add(key);
    (kind === 'category' ? cats : tags).push({ slug, name });
  }
  return { cats, tags };
}

export const CATEGORIES = [
  ['JAV', 'category/jav'], ['Không che', 'category/decensored'], ['Có phụ đề', 'category/english-subbed'],
  ['Amateur', 'category/amateur'], ['Idol', 'category/idol'], ['FC2', 'category/FC2'], ['4K', 'category/4k']
];

// Top 100 tag JavGuru (theo số phim từ /tags/ của site); dùng cho genre options của catalog.
export const TOP_TAGS = ["solowork", "creampie", "big-tits", "amateur", "married", "beautiful-girl", "blowjob", "mature-woman", "slender", "slut", "pov", "3p", "boobs", "cuckold", "squirting", "digital-mosaic", "cowgirl", "schoolgirls", "drama", "titty-fuck", "nasty", "4hr", "uncensored", "shaved", "facials", "cosplay", "affair", "planning", "incest", "handjob", "hardcore", "image-video", "older-sister", "uniform", "documentary", "abuse", "ol", "deep-throat", "huge-butt", "masturbation", "debut-production", "humiliation", "omnibus", "kiss", "other-fetish", "female-college-student", "anal", "orgasm", "gal", "entertainer", "nampa", "promiscuity", "idol", "toy", "butt", "restraint", "voyeur", "lesbian", "massage", "mature", "dirty-words", "sexy", "original", "erotic-wear", "pantyhose", "sister", "cum", "prostitutes", "bukkake", "lotion", "school-uniform", "cunnilingus", "mini", "rape", "female-teacher", "tits", "girl", "risky-mosaic", "various-professions", "outdoors", "beauty-shop", "training", "huge-cock", "busty-fetish", "urination", "mother", "bbw", "nurse", "hot-spring", "sweat", "big-butt", "tall", "sm", "swimsuit", "evil", "submissive-men", "electric-massager", "virgin-man", "lingerie", "leg-fetish"];
export const SORTS = [['Mới nhất', ''], ['Xem nhiều nhất', 'views'], ['Nhiều like nhất', 'likes'], ['Tên A–Z', 'title']];
