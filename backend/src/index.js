const createClient = require('./client');
const createServer = require('./server');

const { ROUTER_URI = 'http://192.168.1.1', ROUTER_PASSWORD, API_WRITE_TOKEN,
  HOST = '127.0.0.1', PORT = '3020' } = process.env;
const connect = password => createClient(ROUTER_URI, password);
const service = ROUTER_PASSWORD && API_WRITE_TOKEN ? connect(ROUTER_PASSWORD) : undefined;
const server = createServer({ connect, service, token: API_WRITE_TOKEN });
server.listen(Number(PORT), HOST, () => console.log('Midnight Router Manager listening on', HOST, server.address().port));

function shutdown() {
  server.close(() => service?.logout().catch(() => {}));
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
