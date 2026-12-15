const encryptedSession = require('./encryptedSession');

const root = '0,0,0,0,0,0';

function createClient(uri, password, request = fetch) {
  if (!password) throw new Error('Set ROUTER_PASSWORD');
  const base = new URL(uri);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('Expected a router HTTP(S) URL without credentials');
  }

  async function send(path, { body, cookie, token, method = 'POST' } = {}) {
    const headers = { Referer: base.origin + '/', 'Content-Type': 'text/plain' };
    if (cookie) headers.Cookie = cookie;
    if (token) headers.TokenID = token;
    const response = await request(base.origin + path, {
      method, headers, body, redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Router HTTP error ' + response.status);
    return response;
  }

  async function login() {
    const params = await (await send('/cgi/getGDPRParm')).text();
    const nn = params.match(/\bnn\s*=\s*"([\da-f]+)"/i)?.[1];
    const ee = params.match(/\bee\s*=\s*"([\da-f]+)"/i)?.[1];
    const seq = params.match(/\bseq\s*=\s*"?(\d+)/)?.[1];
    if (!nn || !ee || !seq) throw new Error('Router login parameters missing');

    const cipher = encryptedSession(nn, ee, Number(seq), password);
    const data = {
      UserName: '', Passwd: Buffer.from(password).toString('base64'),
      Action: '1', stack: root, pstack: root,
    };
    const body = cipher.encode(JSON.stringify({ data, operation: 'cgi', oid: '/cgi/login' }), true);
    const response = await send('/cgi_gdpr?9', { body });
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (!cookie?.startsWith('JSESSIONID=') || cookie === 'JSESSIONID=deleted') {
      throw new Error('Router rejected login');
    }
    checkCgi(cipher.decode(await response.text()));
    const page = await send('/', { method: 'GET', cookie });
    const token = (await page.text()).match(/\bvar token\s*=\s*"([^"]+)"/)?.[1];
    if (!token) throw new Error('Router session token missing');
    return { cipher, cookie, token };
  }

  function checkCgi(text) {
    text = text.replace(/\0+$/, '');
    if (text.trim() && !/^\$\.ret\s*=\s*0;?$/.test(text.trim())) {
      throw new Error('Router rejected CGI request');
    }
  }

  async function call(session, operation, oid, fields = {}) {
    const data = { stack: root, pstack: root, ...fields };
    for (const key of Object.keys(data)) {
      if (typeof data[key] === 'number') data[key] = String(data[key]);
    }
    const body = session.cipher.encode(JSON.stringify({ data, operation, oid }) + '\r\n');
    const response = await send('/cgi_gdpr?9', { ...session, body });
    const text = session.cipher.decode(await response.text());
    if (operation === 'cgi') return checkCgi(text);
    const result = JSON.parse(text);
    if (!result.success) throw new Error('Router rejected ' + oid + ' with code ' + result.errorcode);
    return result.data;
  }

  // Keep lookups and their dependent writes together. Never retry a write.
  let session;
  let tail = Promise.resolve();
  function enqueue(task) {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  }

  function run(task, writable) {
    return enqueue(async () => {
      if (session) {
        try {
          await call(session, 'cgi', '/cgi/clearBusy');
        } catch {
          session = undefined;
        }
      }
      session ??= await login();
      return task({
        routerHost: base.hostname,
        get: (oid, stack = root) => call(session, 'go', oid, { stack }),
        list: oid => call(session, 'gl', oid),
        children: (oid, pstack) => call(session, 'gs', oid, { pstack }),
        ...(writable && {
          add: (oid, fields) => call(session, 'ao', oid, fields),
          set: (oid, fields) => call(session, 'so', oid, fields),
          remove: (oid, stack) => call(session, 'do', oid, { stack }),
          save: () => call(session, 'op', 'ACT_SAVE_CFG'),
        }),
      });
    });
  }

  return {
    read: task => run(task, false),
    write: task => run(task, true),
    logout() {
      return enqueue(async () => {
        const current = session;
        session = undefined;
        if (current) await call(current, 'cgi', '/cgi/logout');
      });
    },
  };
}

module.exports = createClient;
