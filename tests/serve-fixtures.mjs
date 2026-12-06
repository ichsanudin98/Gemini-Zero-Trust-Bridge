import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (!/^\/(tests|extension)\//.test(pathname)) { res.writeHead(404); return res.end(); }
  if (pathname === '/tests/fixtures/popup.html') {
    const html = fs.readFileSync(path.join(root, 'extension/popup.html'), 'utf8').replace('<head>', '<head><base href="/extension/"><script src="/tests/fixtures/popup-mock.js"></script>');
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }); return res.end(html);
  }
  const file = path.resolve(root, `.${decodeURIComponent(pathname)}`);
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.ttf') ? 'font/ttf' : file.endsWith('.png') ? 'image/png' : 'text/plain', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
server.listen(43199, '127.0.0.1', () => console.log('Browser tests: http://127.0.0.1:43199/tests/browser-tests.html'));
