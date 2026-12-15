const { check, InputError } = require('./validation');
const createMonitor = require('./monitor');
const parental = require('./parental');

const writes = new Map(Object.entries({ ...require('./management'), ...parental.writes }));

async function parseBody(req) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 'Expected application/json');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= 4096, 'Request too large');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new InputError('Invalid JSON');
  }
  check(body && typeof body === 'object' && !Array.isArray(body), 'Expected a JSON object');
  return body;
}

function createApi(client) {
  const reads = new Map(Object.entries({
    ...require('./resources'), ...createMonitor(), '/api/parental': parental.read,
  }));
  return async (req, res) => {
    function reply(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ success: status === 200, ...data }));
    }

    const [path, query] = req.url.split('?');
    const write = writes.get(path);
    const read = reads.get(path);
    if (!read && !write) return reply(404, { error: 'Unknown route' });
    const method = write ? 'POST' : 'GET';
    if (req.method !== method) {
      res.setHeader('Allow', method);
      return reply(405, { error: 'Use ' + method });
    }

    try {
      if (read) return reply(200, await client.read(api => read(api, new URLSearchParams(query))));
      const body = await parseBody(req);
      await client.write(api => write(api, body));
      reply(200, {});
    } catch (error) {
      if (error instanceof InputError) return reply(400, { error: error.message });
      reply(502, { error: write ? 'Router request failed. Check current settings before retrying.'
        : 'Router request failed. Check connectivity and credentials.' });
    }
  };
}

module.exports = { createApi, parseBody };
