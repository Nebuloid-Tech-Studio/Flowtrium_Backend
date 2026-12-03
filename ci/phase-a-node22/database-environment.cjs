'use strict';

// Keep this function identical to the embedded local preparation helpers.
// This is a Phase A equality check, never authorization for the Phase B application role.
function verifyDatabaseEnvironment(file, sources) {
  const allowed = new Set(['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD']);
  for (const [label, source] of [['backend .env', file], ...sources]) {
    for (const key of Object.keys(source)) {
      if ((key.startsWith('DB_') && key !== 'DB_SCHEMA_MODE' && !allowed.has(key)) ||
          /^DATABASE(?:_|$)/.test(key) || /^PG[A-Z0-9_]*$/.test(key)) {
        throw new Error('Unreviewed database connection source: ' + label + ' / ' + key);
      }
      if (allowed.has(key) && (!Object.hasOwn(file, key) || typeof file[key] !== 'string' || source[key] !== file[key])) {
        throw new Error('Database setting differs from backend .env: ' + label + ' / ' + key);
      }
    }
  }
}

module.exports = { verifyDatabaseEnvironment };
