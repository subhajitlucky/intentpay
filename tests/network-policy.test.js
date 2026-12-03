'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluateChain,
  assertNetworkAllowed,
  describeNetworkPolicy,
  NetworkPolicyError,
  MAINNET_ACK_PHRASE
} = require('../network-policy');

const MANAGED_ENV = [
  'ALLOWED_CHAIN_IDS',
  'ALLOW_MAINNET_ECDSA_CUSTODY',
  'MAINNET_ECDSA_ACK'
];
const originalEnv = Object.fromEntries(MANAGED_ENV.map((key) => [key, process.env[key]]));

function resetPolicyEnv() {
  for (const key of MANAGED_ENV) {
    if (originalEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = originalEnv[key];
    }
  }
}

test.beforeEach(resetPolicyEnv);
test.after(resetPolicyEnv);

test('default policy allows Sepolia and blocks mainnet', () => {
  const sepolia = evaluateChain(11155111n);
  assert.equal(sepolia.allowed, true);
  assert.equal(sepolia.code, 'ALLOWED');

  const mainnet = evaluateChain(1n);
  assert.equal(mainnet.allowed, false);
  assert.equal(mainnet.code, 'MAINNET_CUSTODY_BLOCKED');
  assert.match(mainnet.reason, /not post-quantum/i);
});

test('unknown chains are rejected by default', () => {
  const decision = evaluateChain(31337n);
  assert.equal(decision.allowed, false);
  assert.equal(decision.code, 'CHAIN_NOT_ALLOWED');
});

test('ALLOWED_CHAIN_IDS extends the testnet allowlist but not mainnet', () => {
  process.env.ALLOWED_CHAIN_IDS = '11155111,31337';
  assert.equal(evaluateChain(31337n).allowed, true);
  assert.equal(evaluateChain(1n).allowed, false);
});

test('invalid ALLOWED_CHAIN_IDS fails closed', () => {
  process.env.ALLOWED_CHAIN_IDS = 'sepolia';
  const decision = evaluateChain(11155111n);
  assert.equal(decision.allowed, false);
  assert.equal(decision.code, 'INVALID_ALLOWED_CHAIN_IDS');
});

test('mainnet requires both explicit opt-ins and still reports a warning', () => {
  process.env.ALLOW_MAINNET_ECDSA_CUSTODY = 'true';
  assert.equal(evaluateChain(1n).allowed, false);

  process.env.MAINNET_ECDSA_ACK = 'wrong phrase';
  assert.equal(evaluateChain(1n).allowed, false);

  process.env.MAINNET_ECDSA_ACK = MAINNET_ACK_PHRASE;
  const decision = evaluateChain(1n);
  assert.equal(decision.allowed, true);
  assert.equal(decision.code, 'MAINNET_OPT_IN');
  assert.match(decision.warning, /not quantum-safe|quantum adversary/i);
});

test('assertNetworkAllowed returns the chain decision for Sepolia', async () => {
  const provider = { getNetwork: async () => ({ chainId: 11155111n }) };
  const decision = await assertNetworkAllowed(provider, { operation: 'test' });
  assert.equal(decision.allowed, true);
  assert.equal(decision.chainId, 11155111n);
});

test('assertNetworkAllowed refuses mainnet with a typed error', async () => {
  const provider = { getNetwork: async () => ({ chainId: 1n }) };
  await assert.rejects(
    () => assertNetworkAllowed(provider, { operation: 'transaction signing' }),
    (error) => {
      assert.ok(error instanceof NetworkPolicyError);
      assert.equal(error.code, 'MAINNET_CUSTODY_BLOCKED');
      assert.match(error.message, /transaction signing refused/i);
      return true;
    }
  );
});

test('assertNetworkAllowed fails closed when the chain cannot be read', async () => {
  const downProvider = {
    getNetwork: async () => {
      throw new Error('rpc unavailable');
    }
  };
  await assert.rejects(
    () => assertNetworkAllowed(downProvider),
    (error) => error instanceof NetworkPolicyError && error.code === 'CHAIN_CHECK_FAILED'
  );

  await assert.rejects(
    () => assertNetworkAllowed(null),
    (error) => error instanceof NetworkPolicyError && error.code === 'CHAIN_CHECK_FAILED'
  );
});

test('health posture never claims quantum safety', () => {
  const posture = describeNetworkPolicy();
  assert.equal(posture.quantumSafe, false);
  assert.equal(posture.signerBackend, 'local-secp256k1');
  assert.equal(posture.mainnetBlocked, true);
  assert.deepEqual(posture.allowedChainIds, ['11155111']);
});
