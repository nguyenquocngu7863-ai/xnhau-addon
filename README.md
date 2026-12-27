# XNhau — Nuvio / Stremio addon (Vercel)

Addon theo Stremio addon protocol cho Nuvio (và Stremio): catalog + meta + stream + search từ xNhau.

## Deploy Vercel
1. Push repo lên GitHub → import ở vercel.com → framework: **Other** (Node 20+).
2. Mở `https://<project>.vercel.app/manifest.json` → thêm vào Nuvio:
   Settings → Content & Discovery → Addons → dán URL `.../manifest.json`.
3. Nếu cần cookie đăng nhập (video `PHPSESSID`): mở `.../configure`, dán cookie → lưu.
   (VN là mặc định, nhiều video không cần cookie.)

## Endpoints
- `GET /manifest.json`
- `GET /configure` — nhập cookie XNhau (lưu localStorage/Vercel KV? -> dùng `cookie` query/path)
- `GET /catalog/movie/xnhau.json`, `/catalog/movie/xnhau/search=<q>.json`, `/catalog/movie/xnhau/genre=<slug>.json`
- `GET /meta/movie/{id}.json`
- `GET /stream/movie/{id}.json`

## Local test
```bash
node local.mjs   # http://localhost:3000/manifest.json
```

## Env (Vercel Project → Settings → Environment Variables)
- `JAVGURU_RELAY` — CF relay worker (mặc định `https://xn-relay.nguyenquocngu7863.workers.dev`)
- `CF_ACCOUNT_ID`, `CF_API_TOKEN` — (tuỳ chọn) Cloudflare Browser Run /script cho server JuicyCodes (AV/IV)
- `XNHAU_COOKIE` — (tuỳ chọn) cookie xNhau mặc định nếu không muốn dùng `/configure`

## Ghi chú deploy
- Function `api/index.js`, `maxDuration: 60` (cần gói Vercel Pro/Hobby cho phép? Hobby max 60s).
- DoodStream dùng `curl` binary nếu có; nếu runtime không có thì tự fallback sang `node:https`.
- Poster JavGuru: trả `posterShape: 'landscape'` (ảnh site vốn ngang 550x374).
