'use strict';

/**
 * Network and custody policy for IntentPay.
 *
 * IntentPay currently custodies secp256k1 keys and signs Ethereum transactions
 * locally. secp256k1 ECDSA is not post-quantum, and Ethereum L1 does not verify
 * ML-DSA signatures. Until the signing path moves to a PQ-capable account
 * abstraction or chain, the only safe default is to refuse mainnet custody.
 *
 * This module is intentionally fail-closed: if the chain ID cannot be read,
 * signing is refused rather than assumed safe.
 */

const MAINNET_CHAIN_ID = 1n;
const DEFAULT_ALLOWED_CHAIN_IDS = Object.freeze([11155111n]); // Sepolia
const MAINNET_ACK_PHRASE = 'I_ACCEPT_ECDSA_QUANTUM_RISK';

class NetworkPolicyError extends Error {
  constructor(message, code = 'NETWORK_POLICY_BLOCKED') {
    super(message);
    this.name = 'NetworkPolicyError';
    this.code = code;
  }
}

function parseChainIdList(raw = process.env.ALLOWED_CHAIN_IDS) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return [...DEFAULT_ALLOWED_CHAIN_IDS];
  }

  const values = String(raw)
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  if (values.length === 0) {
    return [...DEFAULT_ALLOWED_CHAIN_IDS];
  }

  return values.map((value) => {
    if (!/^\d+$/.test(value)) {
      throw new NetworkPolicyError(
        `Invalid chain ID in ALLOWED_CHAIN_IDS: ${value}`,
        'INVALID_ALLOWED_CHAIN_IDS'
      );
    }
    return BigInt(value);
  });
}

function mainnetOptIn() {
  return (
    process.env.ALLOW_MAINNET_ECDSA_CUSTODY === 'true' &&
    process.env.MAINNET_ECDSA_ACK === MAINNET_ACK_PHRASE
  );
}

/**
 * Evaluate a chain ID without making an RPC call.
 * @param {bigint|number|string} chainId
 * @returns {{allowed: boolean, chainId: bigint|null, code: string, reason: string, warning?: string}}
 */
function evaluateChain(chainId) {
  let id;
  try {
    id = BigInt(chainId);
  } catch {
    return {
      allowed: false,
      chainId: null,
      code: 'INVALID_CHAIN_ID',
      reason: `Invalid chain ID: ${String(chainId)}`
    };
  }

  if (id === MAINNET_CHAIN_ID) {
    if (mainnetOptIn()) {
      return {
        allowed: true,
        chainId: id,
        code: 'MAINNET_OPT_IN',
        reason:
          'Ethereum mainnet custody was explicitly enabled. This is NOT quantum-safe: the signing key is secp256k1 ECDSA.',
        warning:
          'Mainnet ECDSA custody is enabled. A quantum adversary could forge signatures and take custody funds. Migrate to a PQ-capable account abstraction or chain.'
      };
    }

    return {
      allowed: false,
      chainId: id,
      code: 'MAINNET_CUSTODY_BLOCKED',
      reason:
        'Ethereum mainnet is blocked because IntentPay custodies secp256k1 keys and signs locally. secp256k1 ECDSA is not post-quantum. Use Sepolia for this prototype, or complete a PQ-capable signing migration and set ALLOW_MAINNET_ECDSA_CUSTODY plus MAINNET_ECDSA_ACK explicitly.'
    };
  }

  let allowedIds;
  try {
    allowedIds = parseChainIdList();
  } catch (error) {
    return {
      allowed: false,
      chainId: id,
      code: error.code || 'INVALID_ALLOWED_CHAIN_IDS',
      reason: error.message
    };
  }

  if (!allowedIds.includes(id)) {
    return {
      allowed: false,
      chainId: id,
      code: 'CHAIN_NOT_ALLOWED',
      reason: `Chain ${id} is not in ALLOWED_CHAIN_IDS (${allowedIds.join(', ')}).`
    };
  }

  return {
    allowed: true,
    chainId: id,
    code: 'ALLOWED',
    reason: `Chain ${id} is allowed for prototype use.`
  };
}

async function resolveChainId(provider) {
  if (!provider || typeof provider.getNetwork !== 'function') {
    throw new NetworkPolicyError(
      'Could not verify the chain ID because the provider does not support getNetwork(). Refusing to sign.',
      'CHAIN_CHECK_FAILED'
    );
  }

  try {
    const network = await provider.getNetwork();
    return network.chainId;
  } catch (error) {
    throw new NetworkPolicyError(
      `Could not verify the chain ID (${error.message}). Refusing to sign.`,
      'CHAIN_CHECK_FAILED'
    );
  }
}

/**
 * Fail-closed chain check. Call before creating a custodial wallet or signing.
 * @param {object} provider ethers provider (or any object with getNetwork())
 * @param {{operation?: string}} options
 */
async function assertNetworkAllowed(provider, { operation = 'wallet operation' } = {}) {
  const chainId = await resolveChainId(provider);
  const decision = evaluateChain(chainId);

  if (!decision.allowed) {
    throw new NetworkPolicyError(`${operation} refused: ${decision.reason}`, decision.code);
  }

  return decision;
}

/**
 * Non-RPC description of the configured policy, suitable for /api/health.
 * Never reports quantum safety as true.
 */
function describeNetworkPolicy() {
  let allowedChainIds;
  try {
    allowedChainIds = parseChainIdList().map(String);
  } catch {
    allowedChainIds = [];
  }

  return {
    signerBackend: 'local-secp256k1',
    quantumSafe: false,
    mainnetBlocked: !mainnetOptIn(),
    mainnetOptIn: mainnetOptIn(),
    allowedChainIds,
    note: 'Ethereum L1 verifies secp256k1 ECDSA. ML-DSA migration requires PQ-capable account abstraction or a PQ-capable chain.'
  };
}

module.exports = {
  MAINNET_CHAIN_ID,
  MAINNET_ACK_PHRASE,
  NetworkPolicyError,
  parseChainIdList,
  evaluateChain,
  assertNetworkAllowed,
  describeNetworkPolicy
};
