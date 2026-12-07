/**
 * Unit tests for the CORS allow-list (middleware/securityMiddleware.js). The API must trust only the
 * exact sites in CLIENT_URL (plus localhost), never a *.vercel.app address guessed from a project name:
 * that address can belong to a stranger (https://driveaway.vercel.app does).
 * Run with:  cd server && npm test
 */
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { isAllowedOrigin, clientUrl } = require('../middleware/securityMiddleware');

const KEYS = ['CLIENT_URL', 'VERCEL_PROJECT_PREFIX', 'VERCEL_PREVIEW_SUFFIX', 'NODE_ENV'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const setEnv = (values) => {
  KEYS.forEach((k) => delete process.env[k]);
  Object.assign(process.env, values);
};
afterEach(() => setEnv(Object.fromEntries(Object.entries(saved).filter(([, v]) => v !== undefined))));

test('allows the exact CLIENT_URL sites and localhost', () => {
  setEnv({ NODE_ENV: 'production', CLIENT_URL: 'https://driveaway-mauve.vercel.app/, https://cars.example.com' });
  assert.equal(isAllowedOrigin('https://driveaway-mauve.vercel.app'), true);
  assert.equal(isAllowedOrigin('https://cars.example.com'), true);
  assert.equal(isAllowedOrigin('http://localhost:5173'), true);
  assert.equal(clientUrl(), 'https://driveaway-mauve.vercel.app');
});

test('does not allow https://<VERCEL_PROJECT_PREFIX>.vercel.app unless it is in CLIENT_URL', () => {
  setEnv({ NODE_ENV: 'production', CLIENT_URL: 'https://driveaway-mauve.vercel.app', VERCEL_PROJECT_PREFIX: 'driveaway' });
  assert.equal(isAllowedOrigin('https://driveaway.vercel.app'), false);
  setEnv({ NODE_ENV: 'production', CLIENT_URL: 'https://driveaway-mauve.vercel.app' });
  assert.equal(isAllowedOrigin('https://driveaway.vercel.app'), false);
});

test('refuses other origins', () => {
  setEnv({ NODE_ENV: 'production', CLIENT_URL: 'https://driveaway-mauve.vercel.app' });
  assert.equal(isAllowedOrigin('https://evil.example'), false);
  assert.equal(isAllowedOrigin('https://driveaway-mauve.vercel.app.evil.example'), false);
});

test('preview deployments are allowed only with VERCEL_PREVIEW_SUFFIX', () => {
  setEnv({ CLIENT_URL: 'https://driveaway-mauve.vercel.app', VERCEL_PROJECT_PREFIX: 'driveaway' });
  assert.equal(isAllowedOrigin('https://driveaway-abc123-myteam.vercel.app'), false);
  setEnv({ CLIENT_URL: 'https://driveaway-mauve.vercel.app', VERCEL_PROJECT_PREFIX: 'driveaway', VERCEL_PREVIEW_SUFFIX: '-myteam.vercel.app' });
  assert.equal(isAllowedOrigin('https://driveaway-abc123-myteam.vercel.app'), true);
  assert.equal(isAllowedOrigin('https://driveaway-abc123-otherteam.vercel.app'), false);
});

test('without CLIENT_URL, email links fall back to the local site, not a guessed Vercel address', () => {
  setEnv({ NODE_ENV: 'production' });
  assert.equal(clientUrl(), 'http://localhost:5173');
});
