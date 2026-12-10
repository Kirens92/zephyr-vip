'use strict';

const PERMISSIONS = ['users', 'reports', 'giveaways', 'points', 'hunts', 'stream', 'links'];

function moderatorPermissions(value) {
  if (value == null) return [...PERMISSIONS];
  try {
    const stored = JSON.parse(value);
    return Array.isArray(stored) ? PERMISSIONS.filter((permission) => stored.includes(permission)) : [];
  } catch { return []; }
}

function staffPermissions(path, method) {
  if (/^\/api\/admin\/predictions\/\d+\/resolve$/.test(path) && method === 'POST') return ['hunts', 'points'];
  if (/^\/api\/admin\/(?:giveaways|claims|entries|blocked)(?:\/|$)/.test(path)) return ['giveaways'];
  if (/^\/api\/admin\/users(?:\/|$)/.test(path)) return ['users'];
  if (/^\/api\/admin\/reports(?:\/|$)/.test(path)) return ['reports'];
  if (/^\/api\/admin\/(?:points|shop)(?:\/|$)/.test(path)) return ['points'];
  if (/^\/api\/admin\/(?:hunts|hunt-bonuses|big-wins|catalog|providers|slots|predictions|upload)(?:\/|$)/.test(path)) return ['hunts'];
  if (/^\/api\/(?:admin\/(?:schedule|live)|streamer\/dashboard)(?:\/|$)/.test(path)) return ['stream'];
  if (/^\/api\/admin\/(?:links|casinos)(?:\/|$)/.test(path)) return ['links'];
  return [];
}

module.exports = { PERMISSIONS, moderatorPermissions, staffPermissions };
