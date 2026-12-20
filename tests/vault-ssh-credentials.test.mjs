import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createVaultManager } from '../server/lib/vault.mjs';
import { redactSecrets } from '../server/lib/secret-redaction.mjs';

function createTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-vault-ssh-'));
  const sqlite = new DatabaseSync(path.join(dir, 'test.db'));
  const vault = createVaultManager({
    db: { db: sqlite },
    config: {
      dataDir: dir,
      vaultMasterKey: 'test-master-key-for-ssh-credentials-suite-32b',
      vaultLeaseDir: path.join(dir, 'leases'),
    },
  });
  return {
    dir,
    sqlite,
    vault,
    cleanup() {
      try { vault.cleanupExpiredLeases(); } catch {}
      try { sqlite.close(); } catch {}
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

test('Vault SSH password mode: upsert, list, reveal, lease with sshpass -f & auto-wipe', async () => {
  const env = createTempEnv();
  try {
    const pwd = 'FnOS_SuperSecret_2026!#';
    const meta = env.vault.upsertSecret({
      keyName: 'fnos_nas_ssh',
      label: '飞牛 NAS SSH',
      category: 'ssh',
      targetHost: '192.168.31.100',
      authType: 'password',
      username: 'jackhe',
      port: 2222,
      password: pwd,
      source: 'chat_card',
    });

    assert.equal(meta.category, 'ssh');
    assert.equal(meta.targetHost, '192.168.31.100');
    assert.deepEqual(meta.sshMeta, {
      authType: 'password',
      username: 'jackhe',
      port: 2222,
      hasPassphrase: false,
    });

    const list = env.vault.listSecrets({ category: 'ssh' });
    assert.equal(list.length, 1);
    assert.equal(list[0].sshMeta?.authType, 'password');
    assert.equal(list[0].sshMeta?.username, 'jackhe');
    assert.equal(list[0].sshMeta?.port, 2222);

    const revealed = env.vault.revealSecret('fnos_nas_ssh');
    assert.equal(revealed.value, pwd);
    assert.equal(revealed.passphrase, undefined);

    // Password is dynamically redacted
    const redacted = redactSecrets(`login attempt failed with ${pwd}`);
    assert.ok(!redacted.includes(pwd), 'password should be redacted');

    const lease = env.vault.issueSecretLease('fnos_nas_ssh', {
      actorRole: 'guardian',
      roomId: 'room_test',
      ttlMs: 250,
    });
    assert.equal(lease.category, 'ssh');
    assert.equal(lease.targetHost, '192.168.31.100');
    assert.equal(lease.sshMeta?.authType, 'password');
    assert.equal(lease.sshMeta?.username, 'jackhe');
    assert.equal(lease.sshMeta?.port, 2222);
    assert.match(lease.usageHint, /sshpass -f/);
    assert.match(lease.usageHint, /jackhe@192\.168\.31\.100/);
    assert.equal(fs.readFileSync(lease.rawFilePath, 'utf8'), pwd);

    const envTxt = fs.readFileSync(lease.envFilePath, 'utf8');
    assert.match(envTxt, /KURO_SSH_AUTH_TYPE='password'/);
    assert.match(envTxt, /KURO_SSH_USER='jackhe'/);
    assert.match(envTxt, /KURO_SSH_PORT='2222'/);
    assert.match(envTxt, /KURO_SSH_HOST='192\.168\.31\.100'/);

    await new Promise((r) => setTimeout(r, 380));
    assert.equal(fs.existsSync(lease.rawFilePath), false);
    assert.equal(fs.existsSync(lease.envFilePath), false);
  } finally {
    env.cleanup();
  }
});

test('Vault SSH private_key + passphrase mode: PEM normalization, dual lease files & auto-wipe', async () => {
  const env = createTempEnv();
  try {
    const rawKey = '-----BEGIN OPENSSH PRIVATE KEY-----\r\nabcdef1234567890TESTKEYDATA\r\n-----END OPENSSH PRIVATE KEY-----';
    const passphrase = 'KeyPassphrase_987654!';
    const meta = env.vault.upsertSecret({
      keyName: 'beijing_vps_ssh',
      label: '北京 VPS SSH',
      category: 'ssh',
      targetHost: '100.64.0.1',
      authType: 'private_key',
      username: 'root',
      port: 22,
      privateKey: rawKey,
      passphrase,
      source: 'manual',
    });

    assert.deepEqual(meta.sshMeta, {
      authType: 'private_key',
      username: 'root',
      port: 22,
      hasPassphrase: true,
    });

    const revealed = env.vault.revealSecret('beijing_vps_ssh');
    assert.ok(revealed.value.endsWith('\n'), 'PEM key must end with trailing newline');
    assert.ok(!revealed.value.includes('\r'), 'CRLF must be normalized to LF');
    assert.equal(revealed.passphrase, passphrase);

    const redacted = redactSecrets(`pass=${passphrase}`);
    assert.ok(!redacted.includes(passphrase), 'passphrase must be dynamically redacted');

    const lease = env.vault.issueSecretLease('beijing_vps_ssh', {
      actorRole: 'guardian',
      roomId: 'room_test',
      ttlMs: 250,
    });
    assert.equal(lease.sshMeta?.authType, 'private_key');
    assert.equal(lease.sshMeta?.hasPassphrase, true);
    assert.ok(lease.passphraseFilePath, 'passphraseFilePath should be issued');
    assert.equal(fs.readFileSync(lease.rawFilePath, 'utf8'), revealed.value);
    assert.equal(fs.readFileSync(lease.passphraseFilePath, 'utf8'), passphrase);
    assert.match(lease.usageHint, /ssh -i/);

    await new Promise((r) => setTimeout(r, 380));
    assert.equal(fs.existsSync(lease.rawFilePath), false);
    assert.equal(fs.existsSync(lease.envFilePath), false);
    assert.equal(fs.existsSync(lease.passphraseFilePath), false);
  } finally {
    env.cleanup();
  }
});

test('Vault secret request create & fulfill with structured SSH password fields', () => {
  const env = createTempEnv();
  try {
    const req = env.vault.createSecretRequest({
      roomId: 'room_nas',
      secretKey: 'fnos_ssh_login',
      label: '飞牛 NAS SSH 登录',
      category: 'ssh',
      targetHost: '192.168.31.100',
      authType: 'password',
      username: 'admin',
      port: 22,
      reason: '登录飞牛 NAS 升级低风险 Docker 容器',
      requestedByRole: 'chief',
    });

    assert.equal(req.category, 'ssh');
    assert.equal(req.authType, 'password');
    assert.equal(req.username, 'admin');
    assert.equal(req.port, 22);

    const res = env.vault.fulfillSecretRequest(req.id, {
      category: 'ssh',
      authType: 'password',
      username: 'jackhe',
      port: 2200,
      targetHost: '192.168.31.100',
      password: 'MyNasPassword#2026',
      actorRole: 'admin',
    });

    assert.equal(res.request.status, 'fulfilled');
    assert.equal(res.request.username, 'jackhe');
    assert.equal(res.request.port, 2200);
    assert.equal(res.request.authType, 'password');
    assert.equal(res.secretMeta.sshMeta?.authType, 'password');
    assert.equal(res.secretMeta.sshMeta?.username, 'jackhe');
    assert.equal(res.secretMeta.sshMeta?.port, 2200);

    // Extra JSON must never store secret plaintext
    const row = env.sqlite.prepare('SELECT extra_json FROM vault_secret_requests WHERE id = ?').get(req.id);
    assert.ok(!String(row.extra_json).includes('MyNasPassword#2026'));
  } finally {
    env.cleanup();
  }
});

test('Frontend SSH card & Vault modal contracts expose password + private key login modes', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const chatJs = fs.readFileSync(path.join(root, 'public/js/views/agent-chat.js'), 'utf8');
  const vaultJs = fs.readFileSync(path.join(root, 'public/js/views/agent-vault.js'), 'utf8');
  const chatCss = fs.readFileSync(path.join(root, 'public/styles/agent-chat.css'), 'utf8');

  for (const token of [
    'data-vault-req-ssh-mode',
    '账号密码登录',
    'SSH 私钥登录',
    'data-vault-req-user',
    'data-vault-req-port',
    'data-vault-req-passphrase',
  ]) {
    assert.ok(chatJs.includes(token), `agent-chat.js should include ${token}`);
  }
  for (const token of [
    'ac-vault-ssh-mode-bar',
    '账号密码登录',
    'SSH 私钥登录',
    'acVaultFieldUser',
    'acVaultFieldPort',
    'acVaultFieldPassphrase',
  ]) {
    assert.ok(vaultJs.includes(token), `agent-vault.js should include ${token}`);
  }
  for (const cls of [
    '.ac-vault-ssh-panel',
    '.ac-vault-ssh-mode-bar',
    '.ac-vault-ssh-conn-grid',
    '.ac-vault-req-textarea',
    '.ac-vault-ssh-chip',
  ]) {
    assert.ok(chatCss.includes(cls), `agent-chat.css should define ${cls}`);
  }
});
