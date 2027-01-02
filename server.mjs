// Stremio/Nuvio addon server cho XNhau.
// Routes: /manifest.json /configure /catalog/{type}/{id}.json /meta/{type}/{id}.json /stream/{type}/{id}.json
import crypto from 'node:crypto';
import { resolveHost, parseList, buildUri, parseStreams, getDetail, fetchText, htmlDecode, FALLBACK_GENRES } from './xnhau.mjs';
import * as jg from './javguru.mjs';
import * as jq from './javquick.mjs';
import * as vs from './vsmov.mjs';
import { LOGO_PNG_B64 } from './logo.mjs';

const LOGO_BUF = Buffer.from(LOGO_PNG_B64, 'base64');

const ADDON_ID = 'com.lampac.nuvio';
const CATALOG_ID = 'xnhau';

// Cookie người dùng (nhập ở /configure). Lưu in-memory + có thể đặt qua env XNHAU_COOKIE.
// Vercel serverless không có file storage bền → cookie lưu localStorage phía browser,
// mỗi request gửi kèm query ?cookie=<base64 cookie> (addon URL gắn config).
const ENV_COOKIE = process.env.XNHAU_COOKIE || '';

// JavQuick genre options (top 100 slug đúng định dạng genre/<id>/<slug>).
const JQ_GENRES = [
  'genre/QxHGjE/solowork', 'genre/GVWkCw/creampie', 'genre/BJiygps/big-tits',
  'genre/BcEqYww/married-woman', 'genre/DFiQTPU/mature-woman', 'genre/javuncensored/jav-uncensored',
  'genre/Ljbfjc/beautiful-girl', 'genre/ogWFog/4hr', 'genre/BMPngcQ/slut', 'genre/BHCJmMg/amateur'
];

function getCookie(req, url) {
  try {
    const c = url.searchParams.get('cookie') || url.searchParams.get('xnhau_cookie');
    if (c) return Buffer.from(c, 'base64').toString('utf8').trim();
  } catch (e) {}
  return ENV_COOKIE;
}

function getJqCookie(url) {
  try {
    const b64 = url.searchParams.get('jq_cookie') || url.searchParams.get('jqcookie');
    if (b64) return Buffer.from(b64, 'base64').toString('utf8').trim();
  } catch (e) {}
  return process.env.JAVQUICK_COOKIE || '';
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
    description: 'xNhau + JavGuru + JavQuick + VsMov — phim cho Nuvio',
    logo: 'https://xnhau-addon.vercel.app/logo.png',
    types: ['movie', 'series'],
    idPrefixes: ['xnhau:', 'jg:', 'jq:', 'tt'],
    resources: [
      { name: 'catalog', types: ['movie'], idPrefixes: ['xnhau:', 'jg:', 'jq:'] },
      { name: 'meta', types: ['movie'], idPrefixes: ['xnhau:', 'jg:', 'jq:'] },
      { name: 'stream', types: ['movie'], idPrefixes: ['xnhau:', 'jg:', 'jq:'] },
      { name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt'] }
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
        type: 'movie', id: 'javquick', name: 'JavQuick Mới nhất',
        extra: [
          { name: 'search' },
          { name: 'genre', options: JQ_GENRES },
          { name: 'skip' }
        ]
      },
      {
        type: 'movie', id: 'javguru', name: 'JavGuru Mới nhất',
        extra: [
          { name: 'search' },
          { name: 'genre', options: [...jg.CATEGORIES.map(c => c[1]), ...jg.TOP_TAGS.map(t => 'tag/' + t)] },
          { name: 'skip' }
        ]
      },
      {
        type: 'movie', id: 'javguru-sort', name: 'JavGuru · Xem nhiều',
        extra: [
          { name: 'genre', options: [...jg.CATEGORIES.map(c => c[1]), ...jg.TOP_TAGS.map(t => 'tag/' + t)] },
          { name: 'skip' }
        ]
      },
      {
        // Catalog ẩn (Nuvio chỉ hiện khi khai báo; cần cho link thể loại/tag bấm được)
        type: 'movie', id: 'javguru-tag', name: 'JavGuru · Thể loại',
        extra: [
          { name: 'genre', options: [...jg.CATEGORIES.map(c => c[1]), ...jg.TOP_TAGS.map(t => 'tag/' + t)] },
          { name: 'skip' }
        ]
      }
    ],
    behaviorHints: { configurable: true, configurationRequired: false }
  };
}

function configurePage(req, url) {
  const cookie = getCookie(req, url);
  const jqCookie = getJqCookie(url);
  const base = `https://${req.headers.host || 'localhost'}`;
  const enc = cookie ? Buffer.from(cookie).toString('base64') : '';
  const jqEnc = jqCookie ? Buffer.from(jqCookie).toString('base64') : '';
  const qp = [enc ? 'cookie=' + encodeURIComponent(enc) : '', jqEnc ? 'jq_cookie=' + encodeURIComponent(jqEnc) : ''].filter(Boolean).join('&');
  const manifestUrl = `${base}/manifest.json` + (qp ? '?' + qp : '');
  // escape
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cấu hình xNhau addon</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;max-width:680px;margin:24px auto;padding:0 16px}
input,textarea,button{width:100%;padding:10px;margin:8px 0;box-sizing:border-box;background:#222;color:#eee;border:1px solid #444;border-radius:8px}
button{background:#e91e63;border:none;font-weight:700} code{word-break:break-all;color:#9ee}</style></head>
<body><h1 style="display:flex;align-items:center;gap:12px"><img src="/logo.png" alt="" width="48" height="48" style="border-radius:12px">Cấu hình xNhau addon</h1>
<p>Dán cookie để mở nội dung cần đăng nhập. Cookie chỉ đi từ addon → site, không lộ ra client.</p>
<label>Cookie xNhau (tuỳ chọn)</label>
<textarea id="c" rows="2" placeholder="PHPSESSID=...; kt_tcookie=1">${esc(cookie)}</textarea>
<label>Cookie JavQuick (tuỳ chọn — mở FullHD / Jav Uncensored)</label>
<textarea id="jq" rows="2" placeholder="_juid=...; _jq_sid=...">${esc(jqCookie)}</textarea>
<button onclick="save()">Lưu &amp; lấy Manifest URL</button>
<h3>Manifest URL để thêm vào Nuvio:</h3>
<div id="url" style="background:#222;padding:10px;border-radius:8px;word-break:break-all"><code>${esc(manifestUrl)}</code></div>
<p style="font-size:13px;color:#aaa">Hoặc nhập Manifest URL trực tiếp ở trên trong Nuvio: Settings → Content &amp; Discovery → Addons.</p>
<script>
function b64(v){return btoa(unescape(encodeURIComponent(v)));}
function save(){
  var v=document.getElementById('c').value.trim(), jq=document.getElementById('jq').value.trim();
  var q=[v?'cookie='+encodeURIComponent(b64(v)):'',jq?'jq_cookie='+encodeURIComponent(b64(jq)):''].filter(Boolean).join('&');
  var u=location.origin+'/manifest.json'+(q?'?'+q:'');
  document.getElementById('url').innerHTML='<code>'+u.replace(/[&<>"']/g,function(ch){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]})+'</code>';
}
</script></body></html>`;
}


// ===== Media proxy same-origin (/pm?u=<encoded>&r=<encoded>) =====
// Một số CDN (STREAM VI vidara, JK maxstream) gắn token với IP của máy fetch → function chạy
// trên Vercel (IP khác client) trả URL client 404/403. Route này để CHÍNH function (cùng IP)
// fetch playlist/segment rồi trả cho client; playlist HLS được rewrite mọi URI về /pm.
function pmLink(origin, url, ref) {
  return `${origin}/pm?u=${encodeURIComponent(url)}${ref ? '&r=' + encodeURIComponent(ref) : ''}`;
}

function rewritePlaylist(text, baseUrl, origin, ref) {
  const dir = baseUrl.slice(0, baseUrl.lastIndexOf('/') + 1);
  return text.split(/\r?\n/).map(line => {
    const tr = line.replace(/\r$/, '');
    if (!tr.trim()) return tr;
    if (tr.startsWith('#')) {
      return tr.replace(/URI="([^"]+)"/g, (m0, u) => {
        let abs = u; if (!/^https?:\/\//i.test(abs)) abs = dir + abs.replace(/^\/+/, '');
        return `URI="${pmLink(origin, abs, ref)}"`;
      });
    }
    let abs = tr.trim(); if (!/^https?:\/\//i.test(abs)) abs = dir + abs.replace(/^\/+/, '');
    return pmLink(origin, abs, ref);
  }).join('\n');
}

// /pm upstream: dùng node:https (không dùng undici fetch — fetch tự thêm
// Accept-Language: * và CDN JavGuru (maxstream/tnmr) trả 403, đã đo).
import https from 'node:https';
import http from 'node:http';

function upstreamRequest(url, headers, timeout = 20000, hops = 5) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const go = (u, hdrs, hop) => {
      let p;
      try { p = new URL(u); } catch { return finish(null); }
      const lib = p.protocol === 'http:' ? http : https;
      const req = lib.request({
        hostname: p.hostname, port: p.port || undefined,
        path: p.pathname + p.search, method: 'GET', headers: hdrs,
        servername: p.hostname, timeout
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hop < hops) {
          res.resume();
          return go(new URL(res.headers.location, u).toString(), hdrs, hop + 1);
        }
        finish({ status: res.statusCode, headers: res.headers, stream: res, url: u });
      });
      req.on('timeout', () => { req.destroy(); finish(null); });
      req.on('error', () => finish(null));
      req.end();
    };
    go(url, headers, 0);
  });
}

async function handlePm(req, res, url) {
  const target = url.searchParams.get('u');
  const ref = url.searchParams.get('r') || '';
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!target || !/^https?:\/\//i.test(target)) { res.statusCode = 400; return res.end('bad url'); }
  // UA cố định upstream: CDN JavGuru (tnmr/maxstream) chặn UA lạ ('node', ExoPlayer...) → 403.
  // Không dùng UA của client.
  const headers = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36' };
  if (req.headers['range']) headers['Range'] = req.headers['range'];
  if (ref) headers['Referer'] = ref;
  else if (/maxstream/i.test(new URL(target).hostname)) headers['Referer'] = 'https://maxstream.org/';
  let up = await upstreamRequest(target, headers, 20000, 5);
  if (!up) { res.statusCode = 502; return res.end('upstream error'); }
  // CDN chặn IP Vercel (403) → thử qua relay worker (egress Cloudflare) rồi mới bỏ.
  if (up.status === 403 || up.status === 404) {
    try {
      const tu = new URL(target);
      const rel = `https://xn-relay.nguyenquocngu7863.workers.dev/${tu.hostname}${tu.pathname}${tu.search}`;
      const up2 = await upstreamRequest(rel, headers, 20000, 5);
      if (up2 && up2.status >= 200 && up2.status < 400) { up.stream.resume(); up = up2; }
      else if (up2) up2.stream.resume();
    } catch (e) {}
  }
  const hdr = up.headers;
  const ct = String(hdr['content-type'] || '').toLowerCase();
  const isPlaylist = /mpegurl|\.m3u8/i.test(ct) || /\.m3u8(\?|$)/i.test(target);
  if (isPlaylist) {
    const chunks = [];
    for await (const c of up.stream) chunks.push(c);
    const buf = Buffer.concat(chunks);
    // Host/protocol từ request hiện tại (Vercel: https + x-forwarded-host; local http://127.0.0.1:3111)
    const protoNow = req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http');
    const origin = `${protoNow}://${req.headers['x-forwarded-host'] || req.headers.host || url.host}`;
    const text = rewritePlaylist(buf.toString('utf8'), target, origin, ref);
    res.statusCode = up.status;
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-store');
    return res.end(text);
  }
  // Binary (mp4/segment): pipe thẳng, không buffer cả file (DD 5.8GB → trước đây timeout).
  res.statusCode = up.status;
  if (ct) res.setHeader('Content-Type', ct);
  if (hdr['content-range']) res.setHeader('Content-Range', hdr['content-range']);
  if (hdr['content-length']) res.setHeader('Content-Length', hdr['content-length']);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-store');
  up.stream.pipe(res);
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
  if (catId === 'javquick') {
    const extra = parseExtra(extraSeg);
    const skip = parseInt(extra.skip || '0', 10) || 0;
    const page = Math.floor(skip / 24) + 1;
    const metas = await jq.catalog({ search: extra.search, category: extra.genre, page, cookie: getJqCookie(url) });
    return json(res, { metas }, 200, 300);
  }
  if (catId === 'javguru' || catId === 'javguru-sort' || catId === 'javguru-tag') {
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
  if (id.startsWith('jq:')) {
    const m = await jq.meta(id, getJqCookie(url));
    return json(res, { meta: m || { id, type: 'movie', name: id } }, 200, 600);
  }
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
  // Tag/category từ trang detail → genres (hiển thị) + links (bấm được, deep link discover).
  const { cats, tags } = jg.parseTags(html || '');
  const genres = [...new Set([...cats.map(c => c.name), ...tags.map(t => t.name)])].slice(0, 30);
  const baseUrl = req.headers['x-forwarded-proto'] ? `${req.headers['x-forwarded-proto']}://${req.headers['x-forwarded-host'] || req.headers.host}` : `http://${req.headers.host}`;
  const manifestUrl = `${baseUrl}/manifest.json`;
  const linkUrl = (kind, slug) => `stremio:///discover/${encodeURIComponent(manifestUrl)}/movie/javguru-tag?genre=${encodeURIComponent(kind + '/' + slug)}`;
  // Diễn viên thật (cast) từ link /actress/<slug>/ của site — để Nuvio hiện đúng mục "Diễn viên",
  // không lẫn tag/category vào đó.
  const actresses = [];
  const aseen = new Set();
  for (const m of (html || '').matchAll(/href="https:\/\/jav\.guru\/actress\/([^"\/]+)\/"[^>]*>([^<]{2,60})</gi)) {
    const slug = m[1], name = htmlDecode(m[2].trim());
    if (!slug || aseen.has(slug)) continue;
    aseen.add(slug);
    actresses.push({ slug, name });
  }
  const links = [
    ...actresses.map(a => ({ name: a.name, category: 'cast', url: `stremio:///search?search=${encodeURIComponent(a.name)}` })),
    ...cats.map(c => ({ name: c.name, category: 'genres', url: linkUrl('category', c.slug) })),
    ...tags.map(t => ({ name: t.name, category: 'genres', url: linkUrl('tag', t.slug) }))
  ];
  json(res, { meta: { id: 'jg:' + gid, type: 'movie', name: htmlDecode(title), poster: img, posterShape: 'landscape', description: htmlDecode(desc), genres, links } }, 200, 600);
}

function jqpLink(origin, s) {
  const p = new URLSearchParams({ u: s.urls[0], iv: s.iv || '', b: String(s.blockSize || 6291456) });
  if (s.chunkSize) p.set('s', String(s.chunkSize));
  if (s.numChunks) p.set('n', String(s.numChunks));
  if (s.urlTemplate) p.set('t', s.urlTemplate);
  return `${origin}/jqp?${p.toString()}`;
}

async function handleJavQuickStream(res, req, url, idRaw) {
  const id = decodeURIComponent(idRaw);
  const protoNow = req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http');
  const base = `${protoNow}://${req.headers['x-forwarded-host'] || req.headers.host || 'localhost'}`;
  const list = await jq.resolveStreams(id, getJqCookie(url));
  const streams = list.map((s, i) => ({
    name: 'JavQuick', title: s.title,
    url: s.encrypted ? jqpLink(base, s) : s.url,
    behaviorHints: { filename: `video${i}.mp4` }
  }));
  json(res, { streams }, 200, 120);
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
  // URL CDN gắn token theo IP mỗi máy fetch: VI (vidara s1q2105), JK (maxstream). Khi function
  // chạy trên Vercel (IP khác client) client sẽ 404/403 → bọc /pm (function fetch cùng IP).
  const protoNow = req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http');
  const base = `${protoNow}://${req.headers['x-forwarded-host'] || req.headers.host || 'localhost'}`;
  const isVercel = !!req.headers['x-vercel-id'] || !!process.env.VERCEL;
  // Local: client (phone/PC cùng IP nhà) tải LU/JK bị CDN 403 → cũng phải bọc /pm (function
  // fetch có relay fallback). DD cũng qua /pm để kèm Referer embed (Dood đòi Referer).
  // VI direct client 200 (token gắn IP nhà) nên chỉ proxy khi trên Vercel.
  const needProxy = (label, u) => !/\/pm\?/.test(u) && (
    /DD|JK|LU/i.test(label) || (isVercel && /VI/i.test(label)) ||
    /latencywriter-uplink\.com|\/engine\/hls/i.test(u)
  );
  // Mốc trả: gom trong ~3.5s. Server nào xong trước trả trước (VI ~1.7s, JK/LU ~2.5s);
  // server chậm (SB hay treo 4-10s) không giữ chân cả request.
  let timer;
  const deadline = new Promise(r => { timer = setTimeout(r, 16000); });
  await Promise.race([Promise.all(fast.map(async (s) => {
    try {
      const st = await jg.resolveServer(s, { useChrome: false });
      for (const x of st) {
        if (!x.url) continue;
        const finalUrl = needProxy(s.label, x.url) ? pmLink(base, x.url, x.referer || null) : x.url;
        out.push({ name: 'JavGuru', title: (x.label || 'Video') + ' · ' + s.label, url: finalUrl,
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

async function handleVsmovStream(res, req, url, type, idRaw) {
  const id = decodeURIComponent(idRaw);
  const protoNow = req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http');
  const base = `${protoNow}://${req.headers['x-forwarded-host'] || req.headers.host || 'localhost'}`;
  const streams = await vs.streams({ type, id, base });
  json(res, { streams }, 200, 120);
}

async function handleStream(res, req, url, type, idRaw) {
  const id = decodeURIComponent(idRaw);
  if (/^tt\d+/i.test(id)) return await handleVsmovStream(res, req, url, type, idRaw);
  if (id.startsWith('jq:')) return await handleJavQuickStream(res, req, url, idRaw);
  if (id.startsWith('jg:')) return await handleJavGuruStream(res, req, url, idRaw);
  const cookie = getCookie(req, url);
  const real = id.startsWith('xnhau:') ? id.slice(6) : id;
  const { html: pageHtml, host } = await getDetail(real, cookie);
  const streams = parseStreams(pageHtml, host);
  const protoNow = req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http');
  const origin = `${protoNow}://${req.headers['x-forwarded-host'] || req.headers.host || 'localhost'}`;
  // get_file/:token đính IP của relay → bọc qua /pm để function fetch (có fallback relay)
  // rồi pipe về client, tránh 403 khi Nuvio tải trực tiếp từ IP khác.
  const out = streams.map(s => ({
    name: 'xNhau',
    title: s.label || 'Video',
    url: pmLink(origin, s.url, host),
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
    // Vercel: query param `__p` do rewrite chèn (xem vercel.json) mang path gốc.
    {
      const u0 = new URL(rawPath, `${proto}://${host}`);
      const p0 = u0.searchParams.get('__p');
      if (p0) {
        u0.searchParams.delete('__p');
        rawPath = '/' + p0.replace(/^\/+/, '') + (u0.search ? u0.search : '');
      }
    }
    const url = new URL(rawPath, `${proto}://${host}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/manifest.json') return json(res, manifest(), 200, 600);
    if (path === '/logo.png') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.end(LOGO_BUF);
    }
    if (path === '/configure' || path === '/') return html(res, configurePage(req, url), 200);
    if (path === '/pm' || path.startsWith('/pm/')) return await handlePm(req, res, url);
    if (path === '/jqp' || path.startsWith('/jqp/')) return await jq.handleJqp(req, res, url);
    if (path === '/vsm/p') return await vs.handlePlaylist(req, res, url);
    if (path === '/vsm/s') return await vs.handleSeg(req, res, url);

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
    res.end('not found');
  } catch (e) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(JSON.stringify({ error: String(e && e.message || e) }));
  }
}
