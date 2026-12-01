// 01.12.26

// What the sites see of the program: always the same browser, a wait when they say too many requests, background requests in a row

const assert = require('assert');
const httpServer = require('http');
const { test } = require('node:test');
const http = require('../src/util/http');
const { getHeaders, browserHeaders, USER_AGENT } = require('../src/util/headers');

function serve(handler) {
  return new Promise((resolve) => {
    const server = httpServer.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('user agent sempre uguale e header da browser', async () => {
  assert.strictEqual(getHeaders(), getHeaders());
  assert.match(USER_AGENT, /Chrome\/\d+\.0\.0\.0/);
  assert.deepStrictEqual(browserHeaders({ 'User-Agent': 'x', referer: 'r' }), {
    'user-agent': 'x', 'accept-language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7', referer: 'r',
  });

  const seen = [];
  const server = await serve((request, response) => {
    seen.push(request.headers);
    response.end('ok');
  });

  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const session = new http.Session({ referer: 'https://sito/' });
    await http.get(url);
    await http.get(url, { session, headers: { 'x-inertia': 'true' } });

    for (const headers of seen) {
      assert.strictEqual(headers['user-agent'], USER_AGENT);
      assert.match(headers['accept-language'], /^it-IT/);
    }
    assert.strictEqual(seen[1].referer, 'https://sito/');
    assert.strictEqual(seen[1]['x-inertia'], 'true');
  } finally {
    server.close();
  }
});

test('sul 429 aspetta il tempo chiesto dal sito', async () => {
  const times = [];
  const server = await serve((request, response) => {
    times.push(Date.now());
    if (times.length === 1) {
      response.writeHead(429, { 'retry-after': '1' });
      response.end();
    } else {
      response.end('ok');
    }
  });

  try {
    const response = await http.get(`http://127.0.0.1:${server.address().port}/`);
    assert.strictEqual(response.status, 200);
    assert.ok(times[1] - times[0] >= 950, `riprovato dopo ${times[1] - times[0]} ms`);
  } finally {
    server.close();
  }

  const fake = (value) => ({ headers: new Headers(value === null ? {} : { 'retry-after': value }) });
  assert.strictEqual(http.getRetryAfter(fake('30'), 5), 30);
  assert.strictEqual(http.getRetryAfter(fake('999'), 5), 120);
  assert.strictEqual(http.getRetryAfter(fake('Wed, 21 Oct 2026 07:28:00 GMT'), 5), 5);
  assert.strictEqual(http.getRetryAfter(fake(null), 5), 5);
});

test('le richieste in background vanno una alla volta con una pausa', async () => {
  const pacer = new http.Pacer(150);
  const start = Date.now();
  const times = await Promise.all([1, 2, 3, 4].map(async () => {
    await pacer.wait();
    return Date.now() - start;
  }));

  times.sort((a, b) => a - b);
  for (let index = 1; index < times.length; index++) {
    assert.ok(times[index] - times[index - 1] >= 140, `pausa di ${times[index] - times[index - 1]} ms`);
  }
});
