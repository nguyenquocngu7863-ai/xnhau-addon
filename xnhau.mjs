// XNhau scraper (port từ lampac Modules/Adult/XNhau cho Node)
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
// Site đổi domain liên tục — đưa host đang sống lên đầu (đồng bộ lampac XNhau).
const HOSTS = [
  'https://xnhauvn.net', 'https://xnhau.tax', 'https://xnhau.uno',
  'https://xnhau.plus', 'https://xnhau.pub', 'https://xnhau.pink',
  'https://xnhauvn.com', 'https://xnhau.nz', 'https://xnhau.moda'
];

let hostCache = { host: null, at: 0 };

export function htmlDecode(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
}

// Relay worker CF (egress Cloudflare) — IP Vercel bị xNhau chặn 403 nên đi qua worker.
const RELAY_BASE = (process.env.XNHAU_RELAY || process.env.JAVGURU_RELAY || 'https://xn-relay.nguyenquocngu7863.workers.dev').replace(/\/+$/, '');
function relayUrl(url) {
  try {
    const u = new URL(url);
    if (!/xnhau/i.test(u.hostname)) return url;
    return `${RELAY_BASE}/${u.hostname}${u.pathname}${u.search}`;
  } catch { return url; }
}

export async function fetchText(url, cookie = '', timeout = 12000, allowDirect = true) {
  let origin = 'https://xnhauvn.net';
  try { origin = new URL(url).origin; } catch (e) {}
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
    'Referer': origin + '/'
  };
  if (cookie) headers['Cookie'] = cookie;
  let res = await fetch(relayUrl(url), { headers, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  if (!res.ok && allowDirect) {
    // 403/000 từ IP hiện tại → thử trực tiếp (khi chạy local có IP riêng)
    try { const direct = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeout) }); if (direct.ok) res = direct; } catch (e) {}
  }
  if (!res.ok) throw new Error('http ' + res.status + ' ' + url);
  return { text: await res.text(), url: url };
}

// Tìm host hoạt động (đổi domain liên tục): chỉ probe qua relay, timeout ngắn để
// không vượt 60s của Vercel function khi nhiều domain cũ đã chết.
export async function resolveHost() {
  if (hostCache.host && Date.now() - hostCache.at < 30 * 60 * 1000) return hostCache.host;
  for (const h of HOSTS) {
    try {
      const { text } = await fetchText(h + '/clip-sex-moi/', '', 8000, false);
      if (/\/video\/\d+\//.test(text)) {
        hostCache = { host: h, at: Date.now() };
        return h;
      }
    } catch (e) {}
  }
  return hostCache.host || HOSTS[0];
}

// Parse block video (div.item) → items { id, href, title, poster, duration, quality }
export function parseList(html, baseHost) {
  const out = [];
  const parts = html.split(/<div\s+class="item[\s"]/);
  for (let i = 1; i < parts.length; i++) {
    const row = parts[i];
    const m = row.match(/<a\s+href="((?:https?:\/\/[^/]+)?\/video\/(\d+)\/[^"]*)"[^>]*\btitle="([^"]+)"/);
    if (!m) continue;
    let href = m[1];
    if (href.startsWith('/')) href = baseHost + href;
    const id = m[2];
    let poster = match(row, /data-original="([^"]+)"/) || match(row, /data-webp="([^"]+)"/);
    if (poster && poster.startsWith('/')) poster = baseHost + poster;
    let duration = match(row, /<span[^>]*class="[^"]*xnvn-dur[^"]*"[^>]*>([^<]+)</) || match(row, /<span[^>]*class="duration"[^>]*>([^<]+)</);
    let quality = match(row, /<span[^>]*class="is-hd"[^>]*>([^<]+)</);
    out.push({
      id, href, title: htmlDecode(m[3]).trim(), poster: poster || null,
      duration: duration ? duration.trim() : null, quality: quality ? quality.trim() : null
    });
  }
  // dedup theo id
  const seen = new Set();
  return out.filter(x => !seen.has(x.id) && seen.add(x.id));
}

function match(s, rx) {
  const m = s.match(rx);
  return m ? htmlDecode(m[1]) : null;
}

// Tạo URL list/search/genre
export function buildUri(host, { search, genre, page = 1 }) {
  if (search) {
    const q = encodeURIComponent(search);
    return `${host}/search/${q}/` + (page > 1 ? `?from=${page}` : '');
  }
  if (genre) {
    const g = encodeURIComponent(genre);
    return `${host}/the-loai/${g}/` + (page > 1 ? `?from=${page}` : '');
  }
  return `${host}/clip-sex-moi/` + (page > 1 ? `?from=${page}` : '');
}

// Stream links từ trang detail: video_url (480p), video_alt_url (720p), fallback iframe/source
export function parseStreams(html, baseHost) {
  const out = [];
  const push = (label, url) => {
    if (!url || !/^https?:\/\//.test(url)) return;
    if (out.some(x => x.url === url)) return;
    out.push({ label, url });
  };
  const m480 = html.match(/video_url:\s*'([^']+)'/);
  const t480 = html.match(/video_url_text:\s*'([^']+)'/);
  if (m480 && m480[1].startsWith('http')) push(t480 ? t480[1] : '480p', m480[1]);
  const m720 = html.match(/video_alt_url:\s*'(https?:\/\/[^']+)'/);
  const t720 = html.match(/video_alt_url_text:\s*'([^']+)'/);
  if (m720) push(t720 ? t720[1] : '720p', m720[1]);
  if (!out.length) {
    let cand = null;
    const ifr = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (ifr) cand = ifr[1];
    if (!cand) {
      const src = html.match(/<source[^>]+src=["']([^"']+)["']/i);
      if (src) cand = src[1];
    }
    if (cand && !/\/static\/media\/|\/static\/|\.git\/images|\/embed\//.test(cand)) {
      if (cand.startsWith('//')) cand = 'https:' + cand;
      else if (cand.startsWith('/')) cand = baseHost + cand;
      push('stream', cand);
    }
  }
  return out.sort((a, b) => rank(b.label) - rank(a.label));
}

function rank(s) {
  s = String(s).toLowerCase();
  if (s.includes('2160') || s.includes('4k')) return 1050;
  if (s.includes('1080')) return 1080;
  if (s.includes('720')) return 720;
  if (s.includes('480')) return 480;
  return 0;
}

export async function getDetail(id, cookie = '') {
  const host = await resolveHost();
  let url;
  if (/^https?:\/\//.test(id)) url = id;
  else if (/^\d+\/[a-z0-9-]+$/i.test(id)) url = `${host}/video/${id}/`;
  else url = `${host}/video/${id}/`;
  const { text } = await fetchText(url, cookie);
  return { html: text, url, host };
}

export const FALLBACK_GENRES = [
  'vietnam', 'tu-quay', 'gai-xinh', 'gai-teen', 'thu-dam', 'hoc-sinh',
  'blowjob-bu-cu', 'vu-bu', 'loan-luan', 'chubby-mum-mim', 'dit-bu-mong-to',
  'sinh-vien', 'khong-long', 'ram-long-lon-nhieu-long', 'cu-bu-cac-to',
  'cap-doi-nguoi-yeu', 'doggy', 'xuat-trong', 'nhan-tran', 'anal',
  'deepthroat-bu-cu-lut-can', 'footjob-thu-dam-bang-chan', 'handjob-hj-quay-tay',
  'bdsm-bao-dam', 'phim-cap-3', 'rau-fwb', 'may-bay-mbbg', 'vo-chong',
  'ngoai-tinh-vung-trom', 'gai-goi', 'sugar-baby-sgbb', 'sex-au-my',
  'lezzie-lesbian', 'gay-dong-tinh-nam', 'ladyboy-chuyen-gioi', 'phim-sex-nhat-ban-jav'
];
