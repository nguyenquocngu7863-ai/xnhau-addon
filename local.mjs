import http from 'node:http';
import handler from './server.mjs';

const server = http.createServer(async (req, res) => {
  try { await handler(req, res); } catch (e) { res.statusCode = 500; res.end(String(e)); }
});
server.listen(3111, () => console.log('xnhao addon: http://localhost:3111/manifest.json'));
