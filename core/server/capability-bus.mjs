/**
 * Kuro Hub Microkernel — Capability Bus & Lifecycle-Bound Event Bus
 *
 * 1. Dependency-injection registry for `provides` / `consumes` capability contracts
 *    (e.g. secret-store, secret-lease, llm-gateway, quota-hub, agent-runtime,
 *    icon-provider, log-aggregator, snapshot-backup, proactive-source).
 *    Higher priority providers seamlessly upgrade lower priority fallbacks
 *    (e.g. Core fallback at priority 0 vs. plugins/vault at priority 100).
 *
 * 2. Lifecycle-bound Pub/Sub event bus (`on`, `once`, `off`, `emit`, `createScopedEvents`,
 *    `removeListenersByPlugin`) so listeners registered by plugins are automatically
 *    cleaned up when a plugin is disabled, unloaded, or deleted.
 */

export const STANDARD_PLUGIN_EVENTS = Object.freeze([
  'plugin:enabled',
  'plugin:disabled',
  'plugin:config:updated',
  'icon:updated',
  'icon:deleted',
  'proxy:route-changed',
  'portal:services-changed',
  'backup:before',
  'backup:after',
]);

export const EXTERNAL_EMITTABLE_STANDARD_EVENTS = Object.freeze([
  'icon:updated',
  'icon:deleted',
  'proxy:route-changed',
  'portal:services-changed',
  'backup:before',
  'backup:after',
]);

function normalizeCapabilityName(raw) {
  const name = String(raw ?? '').trim().toLowerCase();
  if (!name || name.length > 96 || !/^[a-z0-9][a-z0-9._:-]*$/.test(name)) {
    const err = new Error(`Invalid capability name: "${raw}"`);
    err.statusCode = 400;
    throw err;
  }
  return name;
}

function normalizeEventName(raw) {
  const name = String(raw ?? '').trim().toLowerCase();
  if (!name || name.length > 128 || !/^[a-z0-9][a-z0-9._:-]*$/.test(name)) {
    return '';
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
  /** @type {Map<string, Set<{ listener: Function, pluginId: string, once: boolean }>>} */
  const eventListeners = new Map();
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

  /**
   * Subscribe to a bus event with optional plugin ownership for automatic cleanup.
   */
  function on(eventName, listener, { pluginId = 'core', once = false } = {}) {
    const key = normalizeEventName(eventName);
    if (!key || typeof listener !== 'function') return () => false;
    const owner = normalizePluginOwner(pluginId);
    let bucket = eventListeners.get(key);
    if (!bucket) {
      bucket = new Set();
      eventListeners.set(key, bucket);
    }
    for (const existing of bucket) {
      if (existing.listener === listener && existing.pluginId === owner) {
        existing.once = Boolean(once);
        return () => off(key, listener, { pluginId: owner });
      }
    }
    const entry = { listener, pluginId: owner, once: Boolean(once) };
    bucket.add(entry);
    return () => {
      const removed = bucket.delete(entry);
      if (bucket.size === 0) eventListeners.delete(key);
      return removed;
    };
  }

  /**
   * Subscribe to a bus event once.
   */
  function once(eventName, listener, opts = {}) {
    return on(eventName, listener, { ...opts, once: true });
  }

  /**
   * Unsubscribe a listener from a bus event.
   */
  function off(eventName, listener, { pluginId } = {}) {
    const key = normalizeEventName(eventName);
    if (!key || typeof listener !== 'function') return false;
    const bucket = eventListeners.get(key);
    if (!bucket) return false;
    const matchOwner = pluginId !== undefined ? normalizePluginOwner(pluginId) : null;
    let removed = false;
    for (const entry of [...bucket]) {
      if (entry.listener === listener && (matchOwner === null || entry.pluginId === matchOwner)) {
        bucket.delete(entry);
        removed = true;
      }
    }
    if (bucket.size === 0) eventListeners.delete(key);
    return removed;
  }

  /**
   * Emit a bus event synchronously with per-listener error isolation.
   */
  function emit(eventName, payload) {
    const key = normalizeEventName(eventName);
    if (!key) return 0;
    const bucket = eventListeners.get(key);
    if (!bucket || bucket.size === 0) return 0;
    const snapshot = [...bucket];
    let invoked = 0;
    for (const entry of snapshot) {
      if (entry.once) {
        bucket.delete(entry);
        if (bucket.size === 0) eventListeners.delete(key);
      }
      try {
        entry.listener(payload);
        invoked += 1;
      } catch {
        // isolate subscriber errors
      }
    }
    return invoked;
  }

  /**
   * Remove all event listeners owned by `pluginId` (called automatically on plugin disable/unload/delete).
   */
  function removeListenersByPlugin(pluginId) {
    const owner = normalizePluginOwner(pluginId);
    let removed = 0;
    for (const [key, bucket] of [...eventListeners.entries()]) {
      for (const entry of [...bucket]) {
        if (entry.pluginId === owner) {
          bucket.delete(entry);
          removed += 1;
        }
      }
      if (bucket.size === 0) {
        eventListeners.delete(key);
      }
    }
    return removed;
  }

  /**
   * Return a plugin-scoped event facade whose subscriptions are automatically tracked and cleaned up.
   */
  function createScopedEvents(pluginId) {
    const owner = normalizePluginOwner(pluginId);
    return {
      on: (eventName, listener) => on(eventName, listener, { pluginId: owner }),
      once: (eventName, listener) => once(eventName, listener, { pluginId: owner }),
      off: (eventName, listener) => off(eventName, listener, { pluginId: owner }),
      emit: (eventName, payload) => emit(eventName, payload),
    };
  }

  /**
   * List active event subscriptions (sanitized summary without listener functions).
   */
  function listEventSubscriptions() {
    const out = [];
    for (const [event, bucket] of eventListeners.entries()) {
      if (!bucket.size) continue;
      const plugins = [...new Set([...bucket].map((entry) => entry.pluginId))].sort();
      out.push({
        event,
        listenerCount: bucket.size,
        plugins,
      });
    }
    out.sort((a, b) => a.event.localeCompare(b.event));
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
    on,
    once,
    off,
    emit,
    removeListenersByPlugin,
    createScopedEvents,
    listEventSubscriptions,
  };
}
