// 10.11.26

// The names asked over https: the answers, how long they are kept, the dns of the system when DoH is missing

const assert = require('assert');
const http = require('http');
const systemDns = require('dns');
const { test, before, after, beforeEach } = require('node:test');
const dns = require('../src/util/dns');
const request = require('../src/util/http');

const NAMES = { 'bloccato.example.test': '127.0.0.1' };
const realLookup = systemDns.lookup;
const realServers = dns.state.servers;
const asked = { doh: [], system: [] };
let doh;
let site;
let closedPort;

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function lookup(hostname, options = {}) {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, options, (error, address, family) => (error ? reject(error) : resolve(options.all ? address : { address, family })));
  });
}

before(async () => {
  // A DoH server that knows only the names above
  doh = await listen((req, res) => {
    const name = new URL(req.url, 'http://doh').searchParams.get('name');
    const address = NAMES[name];

    asked.doh.push(name);
    res.setHeader('content-type', 'application/dns-json');
    res.end(JSON.stringify(address ? { Status: 0, Answer: [{ name, type: 1, TTL: 300, data: address }] } : { Status: 3 }));
  });

  site = await listen((req, res) => res.end(`pagina di ${req.headers.host}`));

  // A port where nobody answers
  const closed = await listen(() => {});
  closedPort = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));

  // The dns of the system: it knows every name, but with the address of the block page
  systemDns.lookup = (hostname, options, callback) => {
    asked.system.push(hostname);
    process.nextTick(() => (options.all ? callback(null, [{ address: '10.0.0.9', family: 4 }]) : callback(null, '10.0.0.9', 4)));
  };
});

beforeEach(() => {
  dns.reset();
  dns.state.servers = [`http://127.0.0.1:${doh.address().port}/dns-query`];
  asked.doh.length = 0;
  asked.system.length = 0;
});

after(() => {
  systemDns.lookup = realLookup;
  dns.state.servers = realServers;

  for (const server of [doh, site]) {
    server.closeAllConnections();
    server.close();
  }
});

test('un nome è chiesto via DoH e non al dns del sistema', async () => {
  assert.deepStrictEqual(await lookup('bloccato.example.test'), { address: '127.0.0.1', family: 4 });
  assert.deepStrictEqual(await lookup('Bloccato.Example.Test.', { all: true }), [{ address: '127.0.0.1', family: 4 }]);

  // The second answer comes from the one kept
  assert.deepStrictEqual(asked.doh, ['bloccato.example.test']);
  assert.deepStrictEqual(asked.system, []);
});

test('una richiesta arriva al sito anche se il dns del sistema lo blocca', async () => {
  const port = site.address().port;
  const response = await request.get(`http://bloccato.example.test:${port}/it`, { retries: 0 });

  assert.strictEqual(response.text, `pagina di bloccato.example.test:${port}`);
  assert.deepStrictEqual(asked.system, []);
});

test('i nomi della rete di casa restano al dns del sistema', async () => {
  for (const name of ['nas', 'localhost', 'jackett.local', 'fritz.lan']) {
    assert.strictEqual((await lookup(name)).address, '10.0.0.9');
  }

  assert.deepStrictEqual(asked.doh, []);
  assert.strictEqual(asked.system.length, 4);
});

test('un nome che DoH non conosce passa al dns del sistema', async () => {
  assert.strictEqual((await lookup('nas.casa.example')).address, '10.0.0.9');
  assert.deepStrictEqual(asked.doh, ['nas.casa.example']);
  assert.deepStrictEqual(asked.system, ['nas.casa.example']);
});

test('senza DoH si usa il dns del sistema, senza richiederlo a ogni nome', async () => {
  dns.state.servers = [`http://127.0.0.1:${closedPort}/dns-query`];

  assert.strictEqual((await lookup('bloccato.example.test')).address, '10.0.0.9');
  assert.ok(dns.state.pausedUntil > Date.now());

  // During the pause DoH is not asked again, even if it is back
  dns.state.servers = [`http://127.0.0.1:${doh.address().port}/dns-query`];
  assert.strictEqual((await lookup('bloccato.example.test')).address, '10.0.0.9');
  assert.deepStrictEqual(asked.doh, []);
});
