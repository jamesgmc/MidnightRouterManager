class InputError extends Error {}

function check(valid, message) {
  if (!valid) throw new InputError(message);
}

function mac(value) {
  check(typeof value === 'string' && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(value)
    && !(parseInt(value.slice(0, 2), 16) & 1) && value !== '00:00:00:00:00:00',
  'Expected a unicast MAC address with colons');
  return value.toUpperCase();
}

function label(value) {
  check(typeof value === 'string' && /^[\p{L}\p{N} ._-]{1,32}$/u.test(value) && value.trim(),
    'Expected a name of 1 to 32 letters, digits, spaces, dots, underscores or hyphens');
  return value.trim();
}

function flag(value) {
  check(typeof value === 'boolean', 'Expected true or false');
  return Number(value);
}

function unique(rows, predicate) {
  const matches = rows.filter(predicate);
  check(matches.length === 1 && matches[0].stack, 'Expected exactly one matching router record');
  return matches[0];
}

module.exports = { InputError, check, mac, label, flag, unique };
