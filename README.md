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
