/**
 * Kuro Hub Microkernel — Capability Bus
 *
 * Dependency-injection registry for `provides` / `consumes` capability contracts
 * (e.g. secret-store, secret-lease, llm-gateway, quota-hub, agent-runtime,
 * icon-provider, log-aggregator, snapshot-backup, proactive-source).
 *
 * Higher priority providers seamlessly upgrade lower priority fallbacks
 * (e.g. Core fallback at priority 0 vs. plugins/vault at priority 100).
 */

function normalizeCapabilityName(raw) {
  const name = String(raw ?? '').trim().toLowerCase();
  if (!name || name.length > 96 || !/^[a-z0-9][a-z0-9._:-]*$/.test(name)) {
    const err = new Error(`Invalid capability name: "${raw}"`);
    err.statusCode = 400;
    throw err;
  }
  return name;
}

function normalizePluginOwner(raw) {
  const id = String(raw ?? 'core').trim().toLowerCase();
  return id || 'core';
}

export function createCapabilityBus() {
  /** @type {Map<string, Array<{ capability: string, pluginId: string, priority: number, provider: any, registeredAt: string, seq: number }>>} */
  const registry = new Map();
  let seqCounter = 0;

  function sortBucket(bucket) {
    bucket.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.seq - a.seq;
    });
  }

  /**
   * Register (or replace for the same pluginId) a capability provider.
   */
  function register(capability, provider, { pluginId = 'core', priority = 50 } = {}) {
    const cap = normalizeCapabilityName(capability);
    if (provider === undefined || provider === null) {
      const err = new Error(`Capability provider for "${cap}" cannot be null or undefined`);
      err.statusCode = 400;
      throw err;
    }
    const owner = normalizePluginOwner(pluginId);
    const numPriority = Number.isFinite(Number(priority)) ? Number(priority) : 50;

    let bucket = registry.get(cap);
    if (!bucket) {
      bucket = [];
      registry.set(cap, bucket);
    }

    const existingIdx = bucket.findIndex((entry) => entry.pluginId === owner);
    const entry = {
      capability: cap,
      pluginId: owner,
      priority: numPriority,
      provider,
      registeredAt: new Date().toISOString(),
      seq: ++seqCounter,
    };

    if (existingIdx >= 0) {
      bucket[existingIdx] = entry;
    } else {
      bucket.push(entry);
    }
    sortBucket(bucket);

    return {
      capability: entry.capability,
      pluginId: entry.pluginId,
      priority: entry.priority,
      registeredAt: entry.registeredAt,
    };
  }

  /**
   * Unregister a specific (capability, pluginId) provider.
   */
  function unregister(capability, pluginId) {
    const cap = String(capability ?? '').trim().toLowerCase();
    const owner = normalizePluginOwner(pluginId);
    const bucket = registry.get(cap);
    if (!bucket) return false;

    const before = bucket.length;
    const next = bucket.filter((entry) => entry.pluginId !== owner);
    if (next.length === before) return false;

    if (next.length === 0) {
      registry.delete(cap);
    } else {
      registry.set(cap, next);
    }
    return true;
  }

  /**
   * Remove all capability providers registered by `pluginId`.
   */
  function unregisterByPlugin(pluginId) {
    const owner = normalizePluginOwner(pluginId);
    let removed = 0;
    for (const [cap, bucket] of [...registry.entries()]) {
      const next = bucket.filter((entry) => entry.pluginId !== owner);
      const diff = bucket.length - next.length;
      if (diff > 0) {
        removed += diff;
        if (next.length === 0) {
          registry.delete(cap);
        } else {
          registry.set(cap, next);
        }
      }
    }
    return removed;
  }

  /**
   * Return the highest-priority provider for `capability`, or null if absent.
   */
  function get(capability) {
    const cap = String(capability ?? '').trim().toLowerCase();
    const bucket = registry.get(cap);
    if (!bucket || bucket.length === 0) return null;
    return bucket[0].provider;
  }

  /**
   * Return the highest-priority registration entry (metadata + provider) or null.
   */
  function getEntry(capability) {
    const cap = String(capability ?? '').trim().toLowerCase();
    const bucket = registry.get(cap);
    if (!bucket || bucket.length === 0) return null;
    return { ...bucket[0] };
  }

  /**
   * Return all registered providers for `capability`, ordered highest priority first.
   */
  function getAll(capability) {
    const cap = String(capability ?? '').trim().toLowerCase();
    const bucket = registry.get(cap);
    if (!bucket || bucket.length === 0) return [];
    return bucket.map((entry) => entry.provider);
  }

  /**
   * Return all registration entries for `capability`, ordered highest priority first.
   */
  function getAllEntries(capability) {
    const cap = String(capability ?? '').trim().toLowerCase();
    const bucket = registry.get(cap);
    if (!bucket || bucket.length === 0) return [];
    return bucket.map((entry) => ({ ...entry }));
  }

  /**
   * Check whether at least one provider exists for `capability`.
   */
  function has(capability) {
    const cap = String(capability ?? '').trim().toLowerCase();
    const bucket = registry.get(cap);
    return Boolean(bucket && bucket.length > 0);
  }

  /**
   * List all active capabilities and their provider chain (sanitized, without provider instances).
   */
  function listCapabilities() {
    const out = [];
    for (const [cap, bucket] of registry.entries()) {
      if (!bucket.length) continue;
      const top = bucket[0];
      out.push({
        capability: cap,
        providerPluginId: top.pluginId,
        priority: top.priority,
        providerCount: bucket.length,
        providers: bucket.map((entry) => ({
          pluginId: entry.pluginId,
          priority: entry.priority,
          registeredAt: entry.registeredAt,
        })),
      });
    }
    out.sort((a, b) => a.capability.localeCompare(b.capability));
    return out;
  }

  return {
    register,
    unregister,
    unregisterByPlugin,
    get,
    getEntry,
    getAll,
    getAllEntries,
    has,
    listCapabilities,
  };
}
