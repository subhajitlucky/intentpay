'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStubRpc } = require('./helpers/stub-rpc');

// The stub RPC must be bound before the provider is constructed at require time.
const STUB_PORT = 45993;
const stubRpc = createStubRpc({ chainId: '0x1' });
stubRpc.listen(STUB_PORT, '127.0.0.1');

require('./helpers/env');
process.env.RPC_URL = `http://127.0.0.1:${STUB_PORT}`;

const { app } = require('../server');
const walletManager = require('../wallet-manager');

let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve, reject) => {
    stubRpc.once('listening', resolve);
    stubRpc.once('error', reject);
  });

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await new Promise((resolve) => stubRpc.close(resolve));
});

test('health exposes the non-quantum-safe custody posture', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.success, true);
  assert.equal(body.security.quantumSafe, false);
  assert.equal(body.security.signerBackend, 'local-secp256k1');
  assert.equal(body.security.mainnetBlocked, true);
  assert.deepEqual(body.security.allowedChainIds, ['11155111']);
  assert.equal(body.security.custody.quantumSafe, false);
  assert.equal(body.security.custody.signingAlgorithm, 'secp256k1-ecdsa');
});

test('signup is refused on Ethereum mainnet and creates no wallet', async () => {
  const res = await fetch(`${baseUrl}/api/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: 'mainnet-user', password: 'correct-horse-battery' })
  });

  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.code, 'MAINNET_CUSTODY_BLOCKED');
  assert.match(body.message, /mainnet/i);
  assert.equal(walletManager.getWallet('mainnet-user'), undefined);
});

test('an existing wallet still cannot sign on mainnet', async () => {
  const userId = 'mainnet-existing';
  const password = 'correct-horse-battery';

  // Create the wallet directly to simulate a pre-existing keystore; the server
  // guard is what must stop the transaction, not the signup guard.
  const created = await walletManager.createWallet(userId, password);
  assert.equal(created.success, true);

  const login = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, password })
  });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  assert.ok(token);

  const res = await fetch(`${baseUrl}/api/transaction/${userId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      recipient: '0x1111111111111111111111111111111111111111',
      amount: '0.01'
    })
  });

  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.code, 'MAINNET_CUSTODY_BLOCKED');
});
