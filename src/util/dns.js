// 10.11.26

// Names of the sites asked over https (DoH) instead of the dns of the system:
// the dns of a provider answers with its own block page, even when Windows is set on 1.1.1.1

const dns = require('dns');
const net = require('net');

const TIMEOUT = 4;
const MIN_TTL = 60;
const MAX_TTL = 3600;
const PAUSE = 60;                       // After a failure the dns of the system is used for a while
const RECORDS = { 4: 1, 6: 28 };        // A and AAAA
const LOCAL_SUFFIXES = ['.local', '.localhost', '.lan', '.home', '.internal', '.home.arpa'];
const state = {
  // Reached by address: no name has to be found to ask them
  servers: ['https://1.1.1.1/dns-query', 'https://8.8.8.8/resolve'],
  pausedUntil: 0,
};
const cache = new Map();
const running = new Map();


/** Names of the home network (the nas, jackett) are known only by the dns of the system */
function isLocal(hostname) {
  return !hostname.includes('.') || LOCAL_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

async function ask(server, hostname, family) {
  const response = await fetch(`${server}?name=${encodeURIComponent(hostname)}&type=${RECORDS[family]}`, {
    headers: { accept: 'application/dns-json' },
    signal: AbortSignal.timeout(TIMEOUT * 1000),
  });

  if (!response.ok) throw new Error(`DoH ${response.status} ${server}`);

  // 0 is an answer, 3 a name that does not exist: the rest is a server in trouble
  const data = await response.json();
  if (data.Status !== 0 && data.Status !== 3) throw new Error(`DoH status ${data.Status} ${server}`);

  const answers = (data.Answer || []).filter((answer) => answer.type === RECORDS[family] && net.isIP(answer.data) === family);
  const ttl = answers.length ? Math.min(...answers.map((answer) => Number(answer.TTL) || 0), MAX_TTL) : MIN_TTL;

  return { addresses: answers.map((answer) => ({ address: answer.data, family })), ttl: Math.max(ttl, MIN_TTL) };
}

/**
 * Addresses of a name from the first DoH server that answers, kept for the time the answer allows.
 * An empty list means that the name does not exist for them. Throws when no server can be reached.
 */
async function resolve(hostname, family = 4) {
  const key = `${family}:${hostname}`;
  const cached = cache.get(key);

  if (cached && cached.expires > Date.now()) return cached.addresses;
  if (running.has(key)) return running.get(key);
  if (state.pausedUntil > Date.now()) throw new Error('DoH in pausa');

  const task = (async () => {
    try {
      const { addresses, ttl } = await Promise.any(state.servers.map((server) => ask(server, hostname, family)));
      cache.set(key, { addresses, expires: Date.now() + ttl * 1000 });
      return addresses;
    } catch (error) {
      state.pausedUntil = Date.now() + PAUSE * 1000;
      throw error;
    } finally {
      running.delete(key);
    }
  })();

  running.set(key, task);
  return task;
}

/**
 * Same signature of dns.lookup, to be given to the connections.
 * The dns of the system is asked for local names and when DoH does not answer or does not know the name.
 */
function lookup(hostname, options, callback) {
  if (typeof options === 'function') [options, callback] = [{}, options];
  if (typeof options === 'number') options = { family: options };

  const name = String(hostname).toLowerCase().replace(/\.$/, '');
  const family = options.family === 6 || options.family === 'IPv6' ? 6 : 4;
  const system = () => dns.lookup(hostname, options, callback);

  if (net.isIP(name) || isLocal(name)) return system();

  resolve(name, family).then((addresses) => {
    if (!addresses.length) return system();

    // Out of the promise: an error thrown by the callback must not be swallowed
    process.nextTick(() => (options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family)));
  }, system);
}

/** Forget the answers and the pause (tests, a network that has changed) */
function reset() {
  cache.clear();
  running.clear();
  state.pausedUntil = 0;
}

module.exports = { lookup, resolve, reset, state };
