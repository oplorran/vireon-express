function normalizeEmail(value) {
  const v = String(value == null ? '' : value).trim().toLowerCase().slice(0, 200);
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,24}$/.test(v) ? v : null;
}

module.exports = { normalizeEmail };
