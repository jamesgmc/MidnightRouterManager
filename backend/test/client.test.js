const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const createClient = require('../src/client');

function fakeRouter() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 512 });
  const modulus = Buffer.from(publicKey.export({ format: 'jwk' }).n, 'base64url').toString('hex');
  let key, iv;
  const operations = [];
  const messages = [];

  async function request(url, { headers, body }) {
    if (url.endsWith('/cgi/getGDPRParm')) {
      return new Response('var nn="' + modulus + '";var ee="010001";var seq="123";');
    }
    if (url.endsWith('/')) {
      assert.equal(headers.Cookie, 'JSESSIONID=test');
      return new Response('var token="test-token";');
    }

    assert.equal(url, 'http://router.test/cgi_gdpr?9');
    const [, signature, data] = body.match(/^sign=([a-f0-9]+)\r\ndata=(.+)\r\n$/);
    const fields = signature.match(/.{128}/g).map(block =>
      crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_NO_PADDING },
        Buffer.from(block, 'hex')).toString()
    ).join('').replace(/\0+$/, '');
    const hash = crypto.createHash('md5').update('sample').digest('hex');
    assert.ok(fields.endsWith('h=' + hash + '&s=' + (123 + data.length)));
    if (fields.startsWith('key=')) {
      [, key, iv] = fields.match(/^key=(\d{16})&iv=(\d{16})&/);
    } else {
      assert.equal(headers.TokenID, 'test-token');
      assert.equal(headers.Cookie, 'JSESSIONID=test');
    }

    const aes = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const message = JSON.parse(aes.update(data, 'base64', 'utf8') + aes.final('utf8'));
    operations.push(message.oid);
    messages.push(message);
    let reply = '\r\n';
    const responseHeaders = {};
    if (message.oid === '/cgi/login') {
      assert.equal(message.data.UserName, '');
      assert.equal(message.data.Passwd, 'c2FtcGxl');
      assert.equal(message.data.Action, '1');
      responseHeaders['Set-Cookie'] = 'JSESSIONID=test; Path=/';
      reply = '$.ret=0;\0';
    } else if (message.operation !== 'cgi') {
      reply = JSON.stringify({ success: true, data: [message.operation, message.data.pstack] });
    }
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    return new Response(Buffer.concat([cipher.update(reply), cipher.final()]).toString('base64'),
      { headers: responseHeaders });
  }

  return { request, operations, messages };
}

test('encrypted writes use firmware operation names and string fields', async () => {
  const { request, messages } = fakeRouter();
  const client = createClient('http://router.test', 'sample', request);
  await client.read(api => assert.equal(api.add, undefined));
  await client.write(async api => {
    await api.add('DEV2_FW_CHAIN_RULE', { enable: 1, pstack: 'chain' });
    await api.set('DEV2_FW_CHAIN_RULE', { enable: 0, stack: 'rule' });
    await api.remove('DEV2_FW_CHAIN_RULE', 'rule');
    await api.save();
  });
  const changes = messages.slice(-4);
  assert.deepEqual(changes.map(m => m.operation), ['ao', 'so', 'do', 'op']);
  assert.equal(changes[0].data.enable, '1');
  assert.equal(changes[1].data.enable, '0');
  assert.equal(changes[2].data.stack, 'rule');
  assert.equal(changes[3].oid, 'ACT_SAVE_CFG');
});

test('concurrent calls share an encrypted session and logout clears it', async () => {
  const { request, operations } = fakeRouter();
  const client = createClient('http://router.test/', 'sample', request);
  const [first, second] = await Promise.all([
    client.read(api => api.list('DEV2_HOST_ENTRY')),
    client.read(api => api.children('DEV2_FW_CHAIN_RULE', '1,0,0,0,0,0')),
  ]);
  assert.equal(first[0], 'gl');
  assert.deepEqual(second, ['gs', '1,0,0,0,0,0']);
  await client.logout();
  await client.logout();
  assert.deepEqual(operations, ['/cgi/login', 'DEV2_HOST_ENTRY', '/cgi/clearBusy',
    'DEV2_FW_CHAIN_RULE', '/cgi/logout']);
});

test('an expired session triggers a fresh login', async () => {
  const { request, operations } = fakeRouter();
  let expired = false;
  const client = createClient('http://router.test', 'sample', (...args) => {
    if (!expired) return request(...args);
    expired = false;
    return new Response('', { status: 403 });
  });
  await client.read(api => api.get('DEV2_DEV_INFO'));
  expired = true;
  await client.read(api => api.get('DEV2_DEV_INFO'));
  assert.equal(operations.filter(oid => oid === '/cgi/login').length, 2);
});

test('missing credentials or missing router parameters fail before submitting a login', async () => {
  assert.throws(() => createClient('http://router.test', ''), /ROUTER_PASSWORD/);
  const client = createClient('http://router.test', 'sample', async () => new Response(''));
  await assert.rejects(client.read(() => {}), /parameters missing/);
});
