const crypto = require('node:crypto');

// The firmware expects 16 ASCII digits for each AES parameter.
function digits() {
  return crypto.randomInt(1e8).toString().padStart(8, '0') +
    crypto.randomInt(1e8).toString().padStart(8, '0');
}

function encryptedSession(nn, ee, sequence, password) {
  const key = digits();
  const iv = digits();
  const hash = crypto.createHash('md5').update(password).digest('hex');
  const publicKey = crypto.createPublicKey({
    format: 'jwk',
    key: {
      kty: 'RSA',
      n: Buffer.from(nn, 'hex').toString('base64url'),
      e: Buffer.from(ee.padStart(ee.length + ee.length % 2, '0'), 'hex').toString('base64url'),
    },
  });

  // TP-Link calls this a signature. Each RSA block is zero-filled on the right.
  function sign(text) {
    const size = nn.length / 2;
    let signature = '';
    for (let i = 0; i < text.length; i += size) {
      const block = Buffer.alloc(size);
      block.write(text.slice(i, i + size));
      signature += crypto.publicEncrypt({
        key: publicKey, padding: crypto.constants.RSA_NO_PADDING,
      }, block).toString('hex');
    }
    return signature;
  }

  function encode(text, login = false) {
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    const data = Buffer.concat([cipher.update(text), cipher.final()]).toString('base64');
    const prefix = login ? 'key=' + key + '&iv=' + iv + '&' : '';
    const signature = sign(prefix + 'h=' + hash + '&s=' + (sequence + data.length));
    return 'sign=' + signature + '\r\ndata=' + data + '\r\n';
  }

  function decode(data) {
    const cipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([cipher.update(data, 'base64'), cipher.final()]).toString();
  }

  return { encode, decode };
}

module.exports = encryptedSession;
