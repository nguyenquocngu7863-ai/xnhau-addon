// VsMov (vsmov.me) — nguồn stream cho phim Nuvio (id IMDb tt...), port từ
// lampac Modules/OnlineVN/VsMov. Không có catalog riêng: Nuvio gọi
// /stream/{movie|series}/{tt...}.json → tra Cinemeta lấy tên → search VsMov
// → khớp imdb.id → detail → trả link playlist qua /vsm/p (segment qua /vsm/s,
// cắt header PNG của segment polyglot).
import http from 'node:http';
import https from 'node:https';

const API = 'https://vsmov.me';
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36';

function request(url, headers = {}, { timeout = 20000, hops = 4 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const go = (u, h, hop) => {
      let p;
      try { p = new URL(u); } catch { return finish(null); }
      const lib = p.protocol === 'http:' ? http : https;
      const req = lib.request({
        hostname: p.hostname, port: p.port || undefined,
        path: p.pathname + p.search, method: 'GET', headers: h,
        servername: p.hostname, timeout
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hop > 0) {
          res.resume();
          return go(new URL(res.headers.location, u).toString(), h, hop - 1);
        }
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => finish({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks), url: u }));
      });
      req.on('timeout', () => { req.destroy(); finish(null); });
      req.on('error', () => finish(null));
      req.end();
    };
    go(url, headers, hops);
  });
}

const apiHeaders = () => ({ 'User-Agent': UA, 'Accept': 'application/json', 'Referer': API + '/' });
const playlistHeaders = () => ({ 'User-Agent': UA, 'Accept': '*/*', 'Origin': API, 'Referer': API + '/' });
const streamHeaders = playlistHeaders;

// In-memory cache (Vercel warm instance + local): search/detail 2h, Cinemeta 2h.
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  let val = null;
  try { val = await fn(); } catch (e) { val = null; }
  if (val) {
    if (cache.size > 500) cache.clear();
    cache.set(key, { exp: Date.now() + ttlMs, val });
  }
  return val;
}

async function fetchJson(url, headers) {
  const r = await request(url, headers, { timeout: 20000 });
  if (!r || r.status !== 200) return null;
  try { return JSON.parse(r.buf.toString('utf8')); } catch { return null; }
}

function searchApi(keyword, page = 1) {
  const key = `s:${keyword}:${page}`;
  return cached(key, 2 * 3600 * 1000, () => {
    const url = `${API}/api/tim-kiem?keyword=${encodeURIComponent(keyword)}&limit=32&page=${page}`;
    return fetchJson(url, apiHeaders());
  });
}

function detailApi(slug) {
  return cached(`d:${slug}`, 2 * 3600 * 1000, () => {
    const url = `${API}/api/phim/${encodeURIComponent(slug)}`;
    return fetchJson(url, apiHeaders());
  });
}

function cinemetaMeta(type, ttId) {
  return cached(`cm:${type}:${ttId}`, 2 * 3600 * 1000, async () => {
    const url = `https://v3-cinemeta.strem.io/meta/${type}/${encodeURIComponent(ttId)}.json`;
    const d = await fetchJson(url, { 'User-Agent': UA, 'Accept': 'application/json' });
    return d && d.meta ? d.meta : null;
  });
}

function cleanName(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function norm(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function streamUrl(ep) {
  if (!ep) return null;
  let link = ep.link_m3u8;
  if (!link) link = embedM3u8(ep.link_embed);
  if (!link) return null;
  if (link.startsWith('//')) link = 'https:' + link;
  return /^https?:\/\//i.test(link) ? link : null;
}

function embedM3u8(embed) {
  if (!embed) return null;
  try {
    const u = new URL(embed);
    // Embed: https://v{N}.streamvsmov.com/video/{hash} → https://{host}/stream/{hash}/master.m3u8
    if (/streamvsmov\.(com|me)$/i.test(u.hostname) && /^\/video\//i.test(u.pathname)) {
      const hash = u.pathname.replace(/\/+$/, '').split('/').pop();
      if (hash) return `https://${u.hostname}/stream/${hash}/master.m3u8`;
    }
    const val = u.searchParams.get('url');
    return val && /\.m3u8/i.test(val) ? decodeURIComponent(val) : null;
  } catch { return null; }
}

function epSeason(ep) {
  if (!ep) return 1;
  if (Number(ep.season_number) > 0) return Number(ep.season_number);
  const m = String(ep.name || '').match(/(?:season|s|mùa)\s*0*(\d+)/i);
  return m ? parseInt(m[1], 10) : 1;
}

function epNumber(ep) {
  if (!ep) return 0;
  if (Number(ep.episode_number) > 0) return Number(ep.episode_number);
  const name = String(ep.name || '');
  let m = name.match(/(?:episode|ep|tập|tap|series|ser|e)\s*[-._ ]*0*(\d+)/i);
  if (!m) m = name.match(/(?:^|\s)0*(\d+)\s*$/);
  if (!m) m = String(ep.slug || '').match(/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : 0;
}

function seasonOf(movie) {
  const s = `${(movie && movie.name) || ''} ${(movie && movie.origin_name) || ''}`;
  const m = s.match(/(?:phần|phan|season|mùa)\s*0*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

// Tìm phim VsMov khớp id IMDb: ưu tiên khớp imdb.id trong kết quả search, fallback tên+năm.
// Phim bộ VsMov tách mùa thành entry riêng (cùng imdb id, tên có "Phần N"/"Season N")
// → với series phải chọn entry đúng mùa Nuvio yêu cầu.
async function resolveDetail({ type, ttId, season, episode }) {
  const meta = await cinemetaMeta(type, ttId);
  const titles = [];
  if (meta) {
    if (meta.name) titles.push(meta.name);
    if (meta.originalName && meta.originalName !== meta.name) titles.push(meta.originalName);
  }
  if (!titles.length) return null;
  const year = parseInt(String((meta && (meta.year || meta.releaseInfo)) || '').slice(0, 4), 10) || 0;
  const wantSeries = type === 'series';
  const sNum = season || 1;

  const tried = new Set();
  const candidates = [];
  for (const title of titles) {
    const res = await searchApi(title, 1);
    for (const item of (res && res.items) || []) {
      if (!item || !item.slug || tried.has(item.slug)) continue;
      tried.add(item.slug);
      candidates.push(item);
    }
    if (candidates.some(x => String((x.imdb && x.imdb.id) || '').toLowerCase() === ttId.toLowerCase())) break;
  }

  const byImdb = candidates.filter(x => String((x.imdb && x.imdb.id) || '').toLowerCase() === ttId.toLowerCase());
  const titleNorms = new Set(titles.map(norm).filter(Boolean));
  const yearOk = (y) => !year || !Number(y) || Math.abs(Number(y) - year) <= 1;
  const nameOk = (x) => titleNorms.has(norm(x.name)) || titleNorms.has(norm(x.origin_name));
  // Series: năm trên entry VsMov là năm phát sóng mùa (khác năm bắt đầu series) → không lọc năm.
  const byName = candidates.filter(x => nameOk(x) && (wantSeries || yearOk(x.year)));
  // Không khớp imdb/tên(+năm) thì KHÔNG lấy bừa ứng viên khác (tránh Dune 2021 → Dune 2026 CAM).
  let ordered = [...byImdb, ...byName.filter(x => !byImdb.includes(x))];
  if (wantSeries) {
    ordered = ordered.filter(x => {
      const s = seasonOf(x);
      return s === null || s === sNum;
    });
  }
  if (!ordered.length) return null;

  for (const item of ordered.slice(0, 8)) {
    const detail = await detailApi(item.slug);
    if (!detail || !detail.movie || !Array.isArray(detail.episodes) || !detail.episodes.length) continue;
    const m = detail.movie;
    const isSeries = String(m.type || '').toLowerCase() === 'series';
    if (isSeries !== wantSeries) continue;
    const detailImdb = String((m.imdb && m.imdb.id) || '').toLowerCase();
    let exact;
    if (detailImdb) exact = detailImdb === ttId.toLowerCase();
    else if (wantSeries) exact = nameOk(m);
    else exact = nameOk(m) && yearOk(m.year);
    if (!exact) continue;
    if (wantSeries) {
      const ds = seasonOf(m);
      if (ds !== null && ds !== sNum) continue;
    }
    return { detail, seasonEntry: wantSeries && seasonOf(m) === sNum };
  }
  return null;
}

function parseId(id) {
  const s = String(id || '');
  const m = s.match(/^(tt\d+)(?::(\d+))?(?::(\d+))?/i);
  if (!m) return null;
  return { ttId: m[1], season: m[2] ? parseInt(m[2], 10) : 1, episode: m[3] ? parseInt(m[3], 10) : 1 };
}

export async function streams({ type, id, base }) {
  const p = parseId(id);
  if (!p) return [];
  const res = await resolveDetail({ type, ttId: p.ttId, season: p.season, episode: p.episode });
  if (!res) return [];
  const { detail, seasonEntry } = res;
  const movie = detail.movie || {};
  const servers = (detail.episodes || []).map((s, i) => ({
    name: cleanName(s && s.server_name) || `Server ${i + 1}`,
    eps: (s && s.server_data) || []
  }));
  const out = [];
  const playlist = (src) => `${base}/vsm/p?u=${encodeURIComponent(src)}`;

  if (type !== 'series') {
    for (const s of servers) {
      const ep = s.eps.find(e => streamUrl(e));
      if (!ep) continue;
      const extra = [movie.quality, movie.lang].filter(Boolean).join(' · ');
      out.push({
        name: 'VsMov',
        title: `VsMov · ${s.name}${extra ? ' · ' + extra : ''}`,
        url: playlist(streamUrl(ep)),
        behaviorHints: { filename: 'video.m3u8' }
      });
    }
    return out;
  }

  const sNum = p.season || 1;
  const eNum = p.episode || 1;
  for (const s of servers) {
    const eps = s.eps.filter(e => streamUrl(e));
    const hasSeason = eps.some(e => Number(e.season_number) > 0);
    let list = eps;
    if (hasSeason) list = list.filter(e => epSeason(e) === sNum);
    else if (!seasonEntry && sNum !== 1) list = [];
    const ep = list.find(e => epNumber(e) === eNum) || (list.length === 1 && !epNumber(list[0]) ? list[0] : null);
    if (!ep) continue;
    out.push({
      name: 'VsMov',
      title: `VsMov · ${s.name} · Tập ${eNum}`,
      url: playlist(streamUrl(ep)),
      behaviorHints: { filename: 'video.m3u8' }
    });
  }
  return out;
}

// Độ lệch byte đầu tiên của gói TS (segment VsMov bọc header PNG), 0 = không có.
function tsOffset(data) {
  if (!data || data.length < 565) return 0;
  if (!(data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47)) return 0;
  const limit = Math.min(data.length - 564, 8192);
  for (let i = 0; i < limit; i++) {
    if (data[i] === 0x47 && data[i + 188] === 0x47 && data[i + 376] === 0x47 && data[i + 564] === 0x47) return i;
  }
  return 0;
}

export async function handlePlaylist(req, res, url) {
  const target = url.searchParams.get('u');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!target || !/^https?:\/\//i.test(target)) { res.statusCode = 400; return res.end('bad url'); }
  const r = await request(target, playlistHeaders(), { timeout: 20000 });
  if (!r || r.status !== 200) { res.statusCode = 502; return res.end('upstream error'); }
  const text = r.buf.toString('utf8');
  if (!/#EXTM3U/i.test(text)) { res.statusCode = 502; return res.end('bad playlist'); }
  const protoNow = req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http');
  const base = `${protoNow}://${req.headers['x-forwarded-host'] || req.headers.host || url.host}`;
  const dir = target.slice(0, target.lastIndexOf('/') + 1);
  const isMaster = /#EXT-X-STREAM-INF/i.test(text);
  const out = text.split(/\r?\n/).map(line => {
    const tr = line.replace(/\r$/, '');
    if (!tr.trim()) return tr;
    if (tr.startsWith('#')) {
      return tr.replace(/URI="([^"]+)"/g, (m0, u) => {
        let abs = u;
        if (!/^https?:\/\//i.test(abs)) abs = dir + abs.replace(/^\/+/, '');
        const route = /\.m3u8(\?|$)/i.test(abs) ? 'p' : 's';
        return `URI="${base}/vsm/${route}?u=${encodeURIComponent(abs)}"`;
      });
    }
    let abs = tr.trim();
    if (!/^https?:\/\//i.test(abs)) abs = dir + abs.replace(/^\/+/, '');
    const route = (isMaster || /\.m3u8(\?|$)/i.test(abs)) ? 'p' : 's';
    return `${base}/vsm/${route}?u=${encodeURIComponent(abs)}`;
  }).join('\n');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(out);
}

export async function handleSeg(req, res, url) {
  const target = url.searchParams.get('u');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!target || !/^https?:\/\//i.test(target)) { res.statusCode = 400; return res.end('bad url'); }
  const r = await request(target, streamHeaders(), { timeout: 30000 });
  if (!r || r.status !== 200 || !r.buf || !r.buf.length) { res.statusCode = 502; return res.end('upstream error'); }
  let data = r.buf;
  const off = tsOffset(data);
  if (off > 0) data = data.subarray(off);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'video/mp2t');
  res.setHeader('Content-Length', String(data.length));
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.end(data);
}
