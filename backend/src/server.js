const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { createApi, parseBody } = require('./app');
const { InputError } = require('./validation');

const assets = new Map([
  ['/', 'index.html'], ['/styles.css', 'styles.css'], ['/main.js', 'main.js'],
  ['/art.js', 'art.js'], ['/logo.svg', 'logo.svg'],
]);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };
const lifetime = 8 * 3600;

function matches(actual, expected) {
  if (!expected || !actual) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

module.exports = function createServer({ connect, service, token }) {
  const automation = service && token && createApi(service);
  let session;
  let pending = false;
  let failures = [];

  async function signOut() {
    const previous = session;
    session = undefined;
    if (previous) {
      clearTimeout(previous.timer);
      if (previous.paused) await previous.release;
      else {
        await Promise.allSettled(previous.requests);
        await previous.client.logout().catch(() => {});
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    function reply(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: status === 200, ...data }));
    }
    if (assets.has(url) && req.method === 'GET') {
      const name = assets.get(url);
      try {
        const file = await readFile(path.join(__dirname, '../../frontend', name));
        res.writeHead(200, { 'Content-Type': types[name.split('.').pop()] + '; charset=utf-8' });
        return res.end(file);
      } catch {
        return reply(404, { error: 'Missing frontend file' });
      }
    }
    if (req.headers.origin && !['http://', 'https://'].some(p => req.headers.origin === p + req.headers.host)) {
      return reply(403, { error: 'Use the local manager origin' });
    }
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)midnight=([a-f0-9]+)/)?.[1];
    const signedIn = matches(cookie, session?.id);
    function setCookie(value, seconds) {
      res.setHeader('Set-Cookie', 'midnight=' + value + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + seconds);
    }

    if (url === '/auth/session' && req.method === 'GET') {
      const current = signedIn ? session : undefined;
      const warning = current?.paused ? await current.release : null;
      return reply(200, { signedIn, paused: current?.paused ?? false, warning });
    }
    if (url === '/auth/login' && req.method === 'POST') {
      failures = failures.filter(time => time > Date.now() - 60000);
      if (pending || failures.length >= 4) return reply(429, { error: 'Please wait a minute before trying again.' });
      pending = true;
      try {
        const { password } = await parseBody(req);
        if (typeof password !== 'string' || !password || password.length > 256) {
          return reply(400, { error: 'Enter your router password.' });
        }
        await session?.release;
        const client = connect(password);
        await client.read(api => api.get('DEV2_DEV_INFO'));
        // A new router login replaces the previous router session.
        clearTimeout(session?.timer);
        session = {
          id: randomBytes(32).toString('hex'), api: createApi(client), client,
          paused: false, requests: new Set(),
          timer: setTimeout(signOut, lifetime * 1000).unref(),
        };
        failures = [];
        setCookie(session.id, lifetime);
        return reply(200, {});
      } catch (error) {
        if (error instanceof InputError) return reply(400, { error: error.message });
        failures.push(Date.now());
        return reply(401, { error: 'Sign-in failed. Check your router password and connection.' });
      } finally {
        pending = false;
      }
    }
    if (url === '/auth/logout' && req.method === 'POST') {
      if (signedIn) await signOut();
      setCookie('', 0);
      return reply(200, {});
    }
    if (automation && matches(req.headers.authorization, 'Bearer ' + token)) return automation(req, res);
    if (!signedIn) return reply(401, { error: 'Sign in to continue.' });
    const current = session;
    if (url === '/auth/pause' && req.method === 'POST') {
      if (pending) return reply(409, { error: 'A sign-in is in progress. Try again when it finishes.' });
      if (!current.paused) {
        current.paused = true;
        current.release = Promise.allSettled(current.requests)
          .then(() => current.client.logout())
          .then(() => null, () => 'Could not confirm router logout. Manager updates are paused.');
      }
      const warning = await current.release;
      return reply(200, { paused: current.paused, warning });
    }
    if (url === '/auth/resume' && req.method === 'POST') {
      await current.release;
      current.paused = false;
      return reply(200, { paused: false });
    }
    if (current.paused) return reply(409, { paused: true, error: 'Router updates are paused.' });
    const request = current.api(req, res);
    current.requests.add(request);
    try {
      await request;
    } finally {
      current.requests.delete(request);
    }
  });
  let logout;
  server.on('close', () => { logout = signOut(); });
  server.shutdown = async () => {
    await new Promise(resolve => server.close(resolve));
    await logout;
  };
  return server;
};
