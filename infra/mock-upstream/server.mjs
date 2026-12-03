import http from 'node:http';

const PORT = Number(process.env.PORT || 9000);

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);

  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }

  const delayMs = Number(url.searchParams.get('delay_ms') || 0);
  const statusCode = Number(url.searchParams.get('status') || 200);

  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    setTimeout(() => {
      res.writeHead(statusCode, {
        'Content-Type': 'application/json',
        'Server': 'mock-internal-node',
        'X-Powered-By': 'mock-upstream'
      });
      res.end(JSON.stringify({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        headers: req.headers,
        body: body || null,
        timestamp: new Date().toISOString()
      }));
    }, delayMs);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mock upstream listening on :${PORT}`);
});
