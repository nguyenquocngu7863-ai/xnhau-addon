// Stremio/Nuvio addon server cho XNhau.
// Routes: /manifest.json /configure /catalog/{type}/{id}.json /meta/{type}/{id}.json /stream/{type}/{id}.json
import crypto from 'node:crypto';
import { resolveHost, parseList, buildUri, parseStreams, getDetail, fetchText, htmlDecode, FALLBACK_GENRES } from './xnhau.mjs';
import * as jg from './javguru.mjs';

const ADDON_ID = 'com.lampac.nuvio';
const CATALOG_ID = 'xnhau';

// Cookie người dùng (nhập ở /configure). Lưu in-memory + có thể đặt qua env XNHAU_COOKIE.
// Vercel serverless không có file storage bền → cookie lưu localStorage phía browser,
// mỗi request gửi kèm query ?cookie=<base64 cookie> (addon URL gắn config).
const ENV_COOKIE = process.env.XNHAU_COOKIE || '';

function getCookie(req, url) {
  try {
    const c = url.searchParams.get('cookie') || url.searchParams.get('xnhau_cookie');
    if (c) return Buffer.from(c, 'base64').toString('utf8').trim();
  } catch (e) {}
  return ENV_COOKIE;
}

function json(res, obj, status = 200, cache = 300) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', `public, max-age=${cache}`);
  res.end(JSON.stringify(obj));
}

function html(res, body, status = 200) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(body);
}

function manifest() {
  return {
    id: ADDON_ID,
    version: '1.0.0',
    name: 'Lampac',
    description: 'xNhau + JavGuru — phim sex cho Nuvio',
    logo: '',
    types: ['movie'],
    idPrefixes: ['xnhau:', 'jg:'],
    resources: [
      { name: 'catalog', types: ['movie'], idPrefixes: ['xnhau:', 'jg:'] },
      { name: 'meta', types: ['movie'], idPrefixes: ['xnhau:', 'jg:'] },
      { name: 'stream', types: ['movie'], idPrefixes: ['xnhau:', 'jg:'] }
    ],
    catalogs: [
      {
        type: 'movie', id: CATALOG_ID, name: 'xNhau Mới nhất',
        extra: [
          { name: 'search' },
          { name: 'genre', options: FALLBACK_GENRES },
          { name: 'skip' }
        ]
      },
      {
        type: 'movie', id: 'javguru', name: 'JavGuru Mới nhất',
        extra: [
          { name: 'search' },
          { name: 'genre', options: jg.CATEGORIES.map(c => c[1]) },
          { name: 'skip' }
        ]
      },
      {
        type: 'movie', id: 'javguru-sort', name: 'JavGuru · Xem nhiều',
        extra: [
          { name: 'genre', options: jg.CATEGORIES.map(c => c[1]) },
          { name: 'skip' }
        ]
      }
    ],
    behaviorHints: { configurable: true, configurationRequired: false }
  };
}

function configurePage(req, url) {
  const cookie = getCookie(req, url);
  const base = `https://${req.headers.host || 'localhost'}`;
  const enc = cookie ? Buffer.from(cookie).toString('base64') : '';
  const manifestUrl = `${base}/manifest.json` + (enc ? `?cookie=${encodeURIComponent(enc)}` : '');
  // escape
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cấu hình xNhau addon</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;max-width:680px;margin:24px auto;padding:0 16px}
input,textarea,button{width:100%;padding:10px;margin:8px 0;box-sizing:border-box;background:#222;color:#eee;border:1px solid #444;border-radius:8px}
button{background:#e91e63;border:none;font-weight:700} code{word-break:break-all;color:#9ee}</style></head>
<body><h1>Cấu hình xNhau addon</h1>
<p>Nếu gặp video báo "chỉ thành viên mới xem", dán cookie xNhau (PHPSESSID) để addon gửi kèm hạt request. Không có vẫn dùng bình thường phần lớn video.</p>
<label>Cookie xNhau (tuỳ chọn)</label>
<textarea id="c" rows="3" placeholder="PHPSESSID=...; kt_tcookie=1">${esc(cookie)}</textarea>
<button onclick="save()">Lưu &amp; lấy Manifest URL</button>
<h3>Manifest URL để thêm vào Nuvio:</h3>
<div id="url" style="background:#222;padding:10px;border-radius:8px;word-break:break-all"><code>${esc(manifestUrl)}</code></div>
<p style="font-size:13px;color:#aaa">Hoặc nhập Manifest URL trực tiếp ở trên trong Nuvio: Settings → Content &amp; Discovery → Addons.</p>
<script>
function save(){
  var v=document.getElementById('c').value.trim();
  var b=btoa(unescape(encodeURIComponent(v)));
  var u=location.origin+'/manifest.json'+(v?'?cookie='+encodeURIComponent(b):'');
  document.getElementById('url').innerHTML='<code>'+u.replace(/[&<>"']/g,function(ch){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]})+'</code>';
}
</script></body></html>`;
}

function parseExtra(seg) {
  // seg có thể là "search=abc", "genre=vietnam", "skip=24", hoặc kết hợp "search=abc&skip=24"
  const out = {};
  if (!seg) return out;
  for (const kv of seg.split('&')) {
    const i = kv.indexOf('=');
    if (i < 0) continue;
    let k = kv.slice(0, i), v = kv.slice(i + 1);
    try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) {}
    if (k === 'search' || k === 'genre' || k === 'skip') out[k] = v;
  }
  return out;
}

function lumaId(href, id) {
  // site yêu cầu URL có slug: /video/<id>/<slug>/ (không có slug -> 404)
  try {
    const u = new URL(href);
    const m = u.pathname.match(/^\/video\/(\d+)\/([^/]+)\/?$/);
    if (m) return 'xnhau:' + m[1] + '/' + m[2];
  } catch (e) {}
  return 'xnhau:' + id;
}

function jgId(href) {
  try {
    const u = new URL(href);
    const m = u.pathname.match(/^\/(\d{4,})\/([^/]+)\/?$/);
    if (m) return 'jg:' + m[1] + '/' + m[2];
  } catch (e) {}
  return 'jg:' + href;
}

async function handleCatalog(res, req, url, type, catId, extraSeg) {
  if (catId === 'javguru' || catId === 'javguru-sort') {
    return await handleJavGuruCatalog(res, req, url, extraSeg, catId === 'javguru-sort');
  }
  const cookie = getCookie(req, url);
  const extra = parseExtra(extraSeg);
  const host = await resolveHost();
  const skip = parseInt(extra.skip || '0', 10) || 0;
  const page = Math.floor(skip / 24) + 1;
  const uri = buildUri(host, { search: extra.search, genre: extra.genre, page });
  const { text } = await fetchText(uri, cookie);
  const items = parseList(text, host);
  const metas = items.map(x => ({
    id: lumaId(x.href, x.id),
    type: 'movie',
    name: x.title,
    poster: x.poster,
    posterShape: 'landscape',
    description: [x.quality, x.duration].filter(Boolean).join(' · '),
  }));
  json(res, { metas }, 200, 300);
}

async function handleMeta(res, req, url, type, idRaw) {
  let id = decodeURIComponent(idRaw);
  if (id.startsWith('jg:')) return await handleJavGuruMeta(res, req, url, idRaw);
  if (id.startsWith('xnhau:')) id = id.slice(6);
  const cookie = getCookie(req, url);
  const { html: pageHtml, url: pageUrl } = await getDetail(id, cookie);
  const title = match(pageHtml, /<title>([^<]+)<\/title>/) || id;
  json(res, {
    meta: {
      id: 'xnhau:' + id, type: 'movie', name: htmlDecode(title).replace(/\s*-\s*xNhau.*$/i, ''),
      poster: match(pageHtml, /<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) || null,
      posterShape: 'landscape',
      description: match(pageHtml, /<meta[^>]+property="og:description"[^>]+content="([^"]+)"/) || ''
    }
  }, 200, 600);
}

async function handleJavGuruCatalog(res, req, url, extraSeg, forceViews) {
  const extra = parseExtra(extraSeg);
  const skip = parseInt(extra.skip || '0', 10) || 0;
  const page = Math.floor(skip / 24) + 1;
  const sort = forceViews ? 'views' : null;
  const uri = jg.buildUri({ search: extra.search, category: extra.genre, page, sort });
  const html = await jg.fetchHtml(jg.relay(uri), 'inside-article', 3, 9000);
  const items = jg.parseList(html || '');
  const metas = items.map(x => ({
    id: jgIdFor(x.href, x.id),
    // Ảnh JavGuru vốn landscape (550x374) → khai landscape để Nuvio không ép dọc.
    type: 'movie', name: x.name, poster: x.poster || null, posterShape: 'landscape',
    description: ''
  }));
  json(res, { metas }, 200, 300);
}

function jgIdFor(href, id) {
  try {
    const u = new URL(href);
    const m = u.pathname.match(/^\/(\d{4,})\/([^/]+)\/?$/);
    if (m) return 'jg:' + m[1] + '/' + m[2];
  } catch (e) {}
  return 'jg:' + id;
}

async function handleJavGuruMeta(res, req, url, idRaw) {
  let id = decodeURIComponent(idRaw);
  const gid = id.startsWith('jg:') ? id.slice(3) : id;
  const { html } = await jg.getDetail(gid);
  const title = (html && html.match(/<title>([^<]+)<\/title>/i) || [])[1] || gid;
  const img = (html && (html.match(/og:image["'\s]+content="([^"]+)"/i) || html.match(/<img[^>]+src="(https?:\/\/[^"]+)"[^>]*alt/i) || []))[1] || null;
  const desc = (html && (html.match(/name="description"\s+content="([^"]+)"/i) || html.match(/og:description["'\s]+content="([^"]+)"/i) || []))[1] || '';
  json(res, { meta: { id: 'jg:' + gid, type: 'movie', name: htmlDecode(title), poster: img, posterShape: 'landscape', description: htmlDecode(desc) } }, 200, 600);
}

async function handleJavGuruStream(res, req, url, idRaw) {
  let id = decodeURIComponent(idRaw);
  const gid = id.startsWith('jg:') ? id.slice(3) : id;
  const { html } = await jg.getDetail(gid);
  if (!html) return json(res, { streams: [] }, 200, 60);
  const servers = jg.parseServers(html);
  // Thử các server "nhanh" song song (bỏ qua Chrome: VO/JuicyCodes cần browser thật),
  // lấy server nào resolve ra link chơi được 200 trước.
  const order = ['SB', 'VI', 'LU', 'TV', 'JK', 'DD'];
  // VO giờ giải offline (decodeVoEmbed) không cần Chrome; chỉ bỏ server còn cần Chrome (AV/IV JuicyCodes).
  const fast = servers.filter(s => !/AV|IV/.test(s.label))
    .sort((a, b) => (order.findIndex(x => a.label.includes(x)) + 1 || 99) - (order.findIndex(x => b.label.includes(x)) + 1 || 99));
  const out = [];
  // Mốc trả: gom trong ~3.5s. Server nào xong trước trả trước (VI ~1.7s, JK/LU ~2.5s);
  // server chậm (SB hay treo 4-10s) không giữ chân cả request.
  let timer;
  const deadline = new Promise(r => { timer = setTimeout(r, 8000); });
  await Promise.race([Promise.all(fast.map(async (s) => {
    try {
      const st = await jg.resolveServer(s, { useChrome: false });
      for (const x of st) {
        if (!x.url) continue;
        out.push({ name: 'JavGuru', title: (x.label || 'Video') + ' · ' + s.label, url: x.url,
          behaviorHints: { filename: 'video.' + (x.kind === 'mp4' ? 'mp4' : 'm3u8') } });
      }
    } catch (e) {}
  })), deadline]);
  clearTimeout(timer);
  // Chỉ trả stream có playlist/segment 200 khi client tải (đã có verify trong resolveServer).
  const seen = new Set();
  const uniq = out.filter(x => !seen.has(x.url) && seen.add(x.url));
  json(res, { streams: uniq }, 200, 120);
}

function match(s, rx) { const m = s.match(rx); return m ? m[1] : null; }

async function handleStream(res, req, url, type, idRaw) {
  const id = decodeURIComponent(idRaw);
  if (id.startsWith('jg:')) return await handleJavGuruStream(res, req, url, idRaw);
  const cookie = getCookie(req, url);
  const real = id.startsWith('xnhau:') ? id.slice(6) : id;
  const { html: pageHtml, host } = await getDetail(real, cookie);
  const streams = parseStreams(pageHtml, host);
  const out = streams.map(s => ({
    name: 'xNhau',
    title: s.label || 'Video',
    url: s.url,
    behaviorHints: { filename: 'video.mp4' }
  }));
  json(res, { streams: out }, 200, 120);
}

export default async function handler(req, res) {
  try {
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
    const proto = req.headers['x-forwarded-proto'] || 'https';
    // Vercel rewrite (/(.*) -> /api/index.js) làm req.url thành /api/index.js, mất path gốc.
    // Vercel gửi header `x-vercel-original-path` (hoặc `x-forwarded-uri`) — dùng nếu có.
    let rawPath = req.url || '/';
    const origPath = req.headers['x-vercel-original-path'] || req.headers['x-forwarded-uri'] || req.headers['x-invoke-path'] || req.headers['x-original-url'] || req.headers['x-rewrite-url'] || req.headers['x-vercel-path'];
    if (rawPath === '/api/index.js' || rawPath.startsWith('/api/index.js?')) {
      let qs = rawPath.includes('?') ? rawPath.slice(rawPath.indexOf('?')) : '';
      rawPath = (origPath && String(origPath)) || '/' + qs;
      if (!rawPath.startsWith('/')) rawPath = '/' + rawPath;
      if (!rawPath.includes('?') && qs) rawPath += qs;
    }
    const url = new URL(rawPath, `${proto}://${host}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/manifest.json') return json(res, manifest(), 200, 600);
    if (path === '/configure' || path === '/') return html(res, configurePage(req, url), 200);

    let m;
    if ((m = path.match(/^\/catalog\/([^/]+)\/([^/]+)(?:\/(.+?))?\.json$/))) {
      return await handleCatalog(res, req, url, m[1], m[2], m[3]);
    }
    if ((m = path.match(/^\/meta\/([^/]+)\/(.+)\.json$/))) {
      return await handleMeta(res, req, url, m[1], m[2]);
    }
    if ((m = path.match(/^\/stream\/([^/]+)\/(.+)\.json$/))) {
      return await handleStream(res, req, url, m[1], m[2]);
    }
    res.statusCode = 404;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Debug-Url', String(req.url || '').slice(0, 200));
    res.setHeader('X-Debug-Hdrs', Object.keys(req.headers || {}).filter(k => /x-|forward/.test(k)).join(','));
    res.setHeader('X-Debug-Orig', String(req.headers['x-vercel-original-path'] || req.headers['x-forwarded-uri'] || '').slice(0, 120));
    res.end('not found');
  } catch (e) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(JSON.stringify({ error: String(e && e.message || e) }));
  }
}
