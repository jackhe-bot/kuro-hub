/**
 * Shared Real OS / System Brand Icon Renderer
 * Crisp multi-path inline SVG brand vectors for Light & Dark themes (zero external URLs).
 */

const OS_CATALOG = {
  windows: {
    id: 'windows',
    label: 'Windows',
    shortLabel: 'Windows',
    tone: 'blue',
    color: '#0078D4',
    inner:
      '<rect x="2.6" y="2.6" width="8.6" height="8.6" rx="1.2" fill="#0078D4"/>' +
      '<rect x="12.8" y="2.6" width="8.6" height="8.6" rx="1.2" fill="#28A8EA"/>' +
      '<rect x="2.6" y="12.8" width="8.6" height="8.6" rx="1.2" fill="#0078D4"/>' +
      '<rect x="12.8" y="12.8" width="8.6" height="8.6" rx="1.2" fill="#1890E8"/>',
  },
  macos: {
    id: 'macos',
    label: 'macOS',
    shortLabel: 'macOS',
    tone: 'neutral',
    color: '#1d1d1f',
    inner:
      '<path class="os-apple-fill" fill="currentColor" d="M16.36 12.63c-.02-2.06 1.68-3.05 1.76-3.1-.96-1.4-2.45-1.59-2.98-1.61-1.26-.13-2.47.75-3.11.75-.64 0-1.63-.73-2.69-.71-1.38.02-2.66.81-3.37 2.05-1.44 2.5-.37 6.2 1.03 8.23.69.99 1.51 2.11 2.58 2.07 1.04-.04 1.43-.67 2.69-.67 1.25 0 1.61.67 2.7.65 1.12-.02 1.82-1.01 2.5-2.01.79-1.15 1.11-2.27 1.13-2.33-.03-.01-2.22-.85-2.24-3.32zM14.32 6.57c.57-.69.95-1.65.85-2.61-.82.03-1.82.55-2.4 1.24-.52.6-.98 1.58-.86 2.52.92.07 1.85-.46 2.41-1.15z"/>',
  },
  ios: {
    id: 'ios',
    label: 'iOS / iPadOS',
    shortLabel: 'iOS',
    tone: 'blue',
    color: '#007AFF',
    inner:
      '<rect x="6" y="2" width="12" height="20" rx="3" fill="#007AFF"/>' +
      '<rect x="7.4" y="3.5" width="9.2" height="17" rx="1.9" fill="#EBF5FF"/>' +
      '<rect x="9.7" y="4.5" width="4.6" height="1.35" rx="0.68" fill="#007AFF"/>' +
      '<path fill="#007AFF" d="M13.68 12.1c-.01-.87.71-1.29.74-1.31-.41-.59-1.04-.67-1.26-.68-.53-.06-1.04.32-1.31.32-.27 0-.69-.31-1.14-.3-.58.01-1.12.34-1.42.87-.61 1.06-.16 2.62.44 3.48.29.42.64.89 1.09.87.44-.02.6-.28 1.14-.28.53 0 .68.28 1.14.27.47-.01.77-.43 1.06-.85.33-.49.47-.96.48-.98-.01-.01-.94-.36-.96-1.41zm-.86-2.56c.24-.29.4-.7.36-1.1-.35.01-.77.23-1.01.52-.22.25-.41.67-.36 1.06.39.03.78-.19 1.01-.48z"/>' +
      '<rect x="9.8" y="18.6" width="4.4" height="1" rx="0.5" fill="#007AFF" opacity="0.65"/>',
  },
  android: {
    id: 'android',
    label: 'Android',
    shortLabel: 'Android',
    tone: 'ok',
    color: '#3DDC84',
    inner:
      '<path fill="#3DDC84" d="M16.95 10.35l1.48-2.56a.55.55 0 1 0-.95-.55l-1.52 2.64A9.22 9.22 0 0 0 12 9.05c-1.42 0-2.76.3-3.96.83L6.52 7.24a.55.55 0 1 0-.95.55l1.48 2.56C4.47 11.77 2.72 14.37 2.5 17.5h19c-.22-3.13-1.97-5.73-4.55-7.15z"/>' +
      '<circle cx="8.4" cy="14.1" r="1.15" fill="#FFFFFF"/>' +
      '<circle cx="15.6" cy="14.1" r="1.15" fill="#FFFFFF"/>',
  },
  ubuntu: {
    id: 'ubuntu',
    label: 'Ubuntu',
    shortLabel: 'Ubuntu',
    tone: 'warn',
    color: '#E95420',
    inner:
      '<circle cx="12" cy="12" r="10" fill="#E95420"/>' +
      '<circle cx="12" cy="12" r="5.1" fill="none" stroke="#FFFFFF" stroke-width="1.85"/>' +
      '<circle cx="6.2" cy="12" r="2.15" fill="#E95420"/>' +
      '<circle cx="6.2" cy="12" r="1.45" fill="#FFFFFF"/>' +
      '<circle cx="14.9" cy="7" r="2.15" fill="#E95420"/>' +
      '<circle cx="14.9" cy="7" r="1.45" fill="#FFFFFF"/>' +
      '<circle cx="14.9" cy="17" r="2.15" fill="#E95420"/>' +
      '<circle cx="14.9" cy="17" r="1.45" fill="#FFFFFF"/>',
  },
  debian: {
    id: 'debian',
    label: 'Debian',
    shortLabel: 'Debian',
    tone: 'danger',
    color: '#D70A53',
    inner:
      '<path fill="none" stroke="#D70A53" stroke-width="2.15" stroke-linecap="round" d="M13.2 12.2c.65-.45.8-1.35.3-1.95-.6-.72-1.72-.78-2.46-.14-.98.85-1.08 2.4-.2 3.42 1.15 1.34 3.24 1.48 4.62.26 1.75-1.54 1.92-4.3.32-6.12-2.02-2.3-5.64-2.48-8-.4-2.85 2.52-3.08 6.96-.48 9.9 1.76 1.98 4.28 3 6.86 2.93"/>' +
      '<path fill="#D70A53" d="M9.6 18.8c1.45 1.15 3.35 1.78 5.25 1.66-.95.58-2.12.94-3.38.94-1.55 0-2.98-.52-4.12-1.42z" opacity="0.88"/>',
  },
  alpine: {
    id: 'alpine',
    label: 'Alpine Linux',
    shortLabel: 'Alpine',
    tone: 'teal',
    color: '#0D597F',
    inner:
      '<rect x="4.6" y="4.6" width="14.8" height="14.8" rx="3" transform="rotate(45 12 12)" fill="#0D597F"/>' +
      '<path fill="#FFFFFF" d="M5.8 14.8L10.3 8.5l2.5 3.6 1.7-2.4 3.7 5.1H16l-1.5-2.1-1.6 2.1h-2l-1.1-1.6-1.1 1.6z"/>',
  },
  arch: {
    id: 'arch',
    label: 'Arch Linux',
    shortLabel: 'Arch',
    tone: 'blue',
    color: '#1793D1',
    inner:
      '<path fill="#1793D1" d="M12 2.3c-.95 2.32-1.55 3.84-2.62 6.13.66.7 1.47 1.52 2.79 2.44-1.42-.58-2.38-1.17-3.1-1.78C7.69 11.98 5.53 16.09 2.8 21.2c2.83-1.64 5.03-2.65 7.08-3.03-.09-.38-.14-.8-.13-1.23v-.09c.05-1.82.99-3.22 2.11-3.12 1.12.09 1.98 1.64 1.93 3.46-.01.34-.05.67-.12.97 2.02.4 4.19 1.4 6.98 3.04-.55-1.01-1.04-1.92-1.51-2.79-.74-.57-1.51-1.32-3.08-2.13 1.08.28 1.85.61 2.46.97C14.78 10.29 14.48 9.35 12 2.3z"/>',
  },
  centos: {
    id: 'centos',
    label: 'Rocky / CentOS / RHEL',
    shortLabel: 'RHEL',
    tone: 'ok',
    color: '#10B981',
    inner:
      '<circle cx="12" cy="12" r="9.6" fill="#10B981"/>' +
      '<path fill="#262577" d="M17.8 19.6a9.6 9.6 0 0 1-11.6 0l4.6-4.6 2.1 2.1 2.6-2.6z"/>' +
      '<path fill="#FFFFFF" d="M12 6.8l5.6 5.6-1.9 1.9-3.7-3.7-4.5 4.5-1.9-1.9z"/>',
  },
  fedora: {
    id: 'fedora',
    label: 'Fedora',
    shortLabel: 'Fedora',
    tone: 'blue',
    color: '#51A2DA',
    inner:
      '<path fill="#3C6EB4" d="M12 2.2C6.59 2.2 2.2 6.59 2.2 12v6.6c0 1.77 1.43 3.2 3.2 3.2H12c5.41 0 9.8-4.39 9.8-9.8S17.41 2.2 12 2.2z"/>' +
      '<path fill="none" stroke="#51A2DA" stroke-width="1.3" d="M12 3.5c4.69 0 8.5 3.81 8.5 8.5s-3.81 8.5-8.5 8.5" opacity="0.6"/>' +
      '<path fill="none" stroke="#FFFFFF" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" d="M15.4 9.2a2.5 2.5 0 1 0-2.5 2.5v3.1a2.5 2.5 0 1 1-2.5-2.5h4.5"/>',
  },
  openwrt: {
    id: 'openwrt',
    label: 'iStoreOS / OpenWrt',
    shortLabel: 'OpenWrt',
    tone: 'teal',
    color: '#00B5E2',
    inner:
      '<circle cx="12" cy="13.2" r="2.1" fill="#00B5E2"/>' +
      '<path fill="none" stroke="#00B5E2" stroke-width="2.1" stroke-linecap="round" d="M8.3 10.3a5.2 5.2 0 0 1 7.4 0"/>' +
      '<path fill="none" stroke="#00B5E2" stroke-width="2.1" stroke-linecap="round" d="M5.5 7.5a9.1 9.1 0 0 1 13 0"/>' +
      '<path fill="none" stroke="#0284C7" stroke-width="2.1" stroke-linecap="round" d="M5.2 16.4a8.2 8.2 0 0 0 13.6 0"/>' +
      '<path fill="none" stroke="#00B5E2" stroke-width="1.8" stroke-linecap="round" d="M8.5 18.8a4.8 4.8 0 0 0 7 0"/>',
  },
  ikuai: {
    id: 'ikuai',
    label: 'iKuai 爱快',
    shortLabel: 'iKuai',
    tone: 'blue',
    color: '#2563EB',
    inner:
      '<rect x="2.5" y="2.5" width="19" height="19" rx="5.2" fill="#2563EB"/>' +
      '<path fill="none" stroke="#F97316" stroke-width="2.3" stroke-linecap="round" d="M6.2 8.3c2.2-2.1 5.3-2.7 8.3-1.6"/>' +
      '<path fill="#FFFFFF" d="M7.2 10.5h2.2v6.8H7.2zm4.3 0h2.4l-2.3 3.3 2.7 3.5h-2.5l-2.3-3.2z"/>' +
      '<circle cx="16.9" cy="8.1" r="1.65" fill="#F97316"/>',
  },
  fnos: {
    id: 'fnos',
    label: '飞牛 fnOS',
    shortLabel: 'fnOS',
    tone: 'blue',
    color: '#1677FF',
    inner:
      '<rect x="2.5" y="2.5" width="19" height="19" rx="5.2" fill="#1677FF"/>' +
      '<path fill="none" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" d="M6.2 7.5c.3 2.4 2.2 3.8 5.8 3.8s5.5-1.4 5.8-3.8"/>' +
      '<rect x="6.8" y="12.2" width="10.4" height="5.4" rx="1.4" fill="#FFFFFF" opacity="0.96"/>' +
      '<circle cx="9.6" cy="14.9" r="0.95" fill="#1677FF"/>' +
      '<rect x="11.9" y="14.2" width="3.5" height="1.4" rx="0.7" fill="#1677FF"/>',
  },
  synology: {
    id: 'synology',
    label: 'Synology DSM',
    shortLabel: 'DSM',
    tone: 'indigo',
    color: '#0EA5E9',
    inner:
      '<rect x="3.2" y="3.5" width="17.6" height="17" rx="3.2" fill="#1E3A8A"/>' +
      '<rect x="5.4" y="6" width="3.5" height="12" rx="1" fill="#0EA5E9"/>' +
      '<rect x="10.25" y="6" width="3.5" height="12" rx="1" fill="#38BDF8"/>' +
      '<rect x="15.1" y="6" width="3.5" height="7.5" rx="1" fill="#0EA5E9" opacity="0.88"/>' +
      '<circle cx="16.85" cy="15.4" r="1.05" fill="#34D399"/>' +
      '<circle cx="16.85" cy="17.8" r="0.85" fill="#38BDF8"/>',
  },
  freebsd: {
    id: 'freebsd',
    label: 'FreeBSD / BSD',
    shortLabel: 'BSD',
    tone: 'danger',
    color: '#AB2B28',
    inner:
      '<path fill="#DC2626" d="M6.4 5.2c-1.5-.8-3-.3-2.5 1.3.35 1.1 1.4 2.3 2.5 2.9-.7 1.1-1.1 2.4-1.1 3.8 0 4 3.2 7.2 7.2 7.2s7.2-3.2 7.2-7.2c0-1.4-.4-2.7-1.1-3.8 1.1-.6 2.15-1.8 2.5-2.9.5-1.6-1-2.1-2.5-1.3-1 .55-1.9 1.4-2.3 2.2a7.2 7.2 0 0 0-7.6 0C8.3 6.6 7.4 5.75 6.4 5.2z"/>' +
      '<path fill="#FFFFFF" d="M12.5 9.2a4 4 0 0 0-3.5 5.9c1.2-1.8 3.6-2.9 6.3-2.6a4 4 0 0 0-2.8-3.3z" opacity="0.28"/>',
  },
  proxmox: {
    id: 'proxmox',
    label: 'Proxmox VE',
    shortLabel: 'PVE',
    tone: 'warn',
    color: '#E57000',
    inner:
      '<path fill="none" stroke="#E57000" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="M5.2 6.8 10.2 12l-5 5.2"/>' +
      '<path fill="none" stroke="#E57000" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="M18.8 6.8 13.8 12l5 5.2"/>' +
      '<path fill="none" stroke="#64748B" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" d="M8 4.4 12 8.4l4-4"/>' +
      '<path fill="none" stroke="#64748B" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" d="M8 19.6 12 15.6l4 4"/>',
  },
  docker: {
    id: 'docker',
    label: 'Docker / K8s',
    shortLabel: 'Docker',
    tone: 'blue',
    color: '#2496ED',
    inner:
      '<rect x="6.2" y="8.2" width="2.5" height="2.2" rx="0.4" fill="#2496ED"/>' +
      '<rect x="9.3" y="8.2" width="2.5" height="2.2" rx="0.4" fill="#38BDF8"/>' +
      '<rect x="12.4" y="8.2" width="2.5" height="2.2" rx="0.4" fill="#2496ED"/>' +
      '<rect x="9.3" y="5.4" width="2.5" height="2.2" rx="0.4" fill="#2496ED"/>' +
      '<rect x="12.4" y="5.4" width="2.5" height="2.2" rx="0.4" fill="#38BDF8"/>' +
      '<path fill="#2496ED" d="M21.4 11.6c-.85-.55-2.05-.65-2.95-.35-.25-1.15-1-2.05-1.95-2.6-.45.75-.6 1.9-.2 2.85-.55.3-1.45.45-2.3.45H3.1c-.25 2.75.6 5.2 2.55 6.65 1.5 1.1 3.6 1.55 5.85 1.55 4.45 0 7.75-2.15 9.15-6.1.75.05 1.55-.1 2.05-.65-.2-.7-.75-1.4-1.3-1.8z"/>' +
      '<circle cx="7.4" cy="14.7" r="0.85" fill="#FFFFFF"/>',
  },
  homeassistant: {
    id: 'homeassistant',
    label: 'Home Assistant',
    shortLabel: 'HAOS',
    tone: 'teal',
    color: '#18BCF2',
    inner:
      '<path fill="#18BCF2" d="M12 2.8 2.8 11.4c-.4.37-.14 1.04.4 1.04H5v7.36c0 .88.72 1.6 1.6 1.6h10.8c.88 0 1.6-.72 1.6-1.6v-7.36h1.8c.54 0 .8-.67.4-1.04L12 2.8z"/>' +
      '<path fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M12 21.4v-9.6M12 16.8l-3.4-2.6v-1.8M12 15.6l3.4-2.4v-1.4"/>' +
      '<circle cx="12" cy="10.4" r="1.45" fill="#FFFFFF"/>' +
      '<circle cx="8.6" cy="11.6" r="1.25" fill="#FFFFFF"/>' +
      '<circle cx="15.4" cy="11" r="1.25" fill="#FFFFFF"/>',
  },
  linux: {
    id: 'linux',
    label: 'Linux',
    shortLabel: 'Linux',
    tone: 'ok',
    color: '#F59E0B',
    inner:
      '<ellipse cx="12" cy="12.6" rx="6.4" ry="8.4" fill="#1E293B" stroke="#475569" stroke-width="0.9"/>' +
      '<ellipse cx="12" cy="14.3" rx="4.2" ry="5.5" fill="#F8FAFC"/>' +
      '<circle cx="9.8" cy="8.4" r="1.35" fill="#FFFFFF"/>' +
      '<circle cx="14.2" cy="8.4" r="1.35" fill="#FFFFFF"/>' +
      '<circle cx="10.1" cy="8.5" r="0.65" fill="#0F172A"/>' +
      '<circle cx="13.9" cy="8.5" r="0.65" fill="#0F172A"/>' +
      '<path fill="#F59E0B" d="M9.7 10.6c.8-.55 3.8-.55 4.6 0 .35.25.25.85-.25 1.2-.85.6-3.25.6-4.1 0-.5-.35-.6-.95-.25-1.2z"/>' +
      '<ellipse cx="8.4" cy="20.1" rx="2.3" ry="1.25" fill="#EA580C"/>' +
      '<ellipse cx="15.6" cy="20.1" rx="2.3" ry="1.25" fill="#EA580C"/>',
  },
  lxc: {
    id: 'lxc',
    label: 'LXC 容器',
    shortLabel: 'LXC',
    tone: 'teal',
    color: '#14B8A6',
    inner:
      '<path fill="#5EEAD4" d="M12 2.6 20.2 7.2 12 11.8 3.8 7.2z"/>' +
      '<path fill="#14B8A6" d="M3.8 7.2 12 11.8v9.6l-8.2-4.6z"/>' +
      '<path fill="#0D9488" d="M20.2 7.2 12 11.8v9.6l8.2-4.6z"/>' +
      '<path fill="none" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round" opacity="0.65" d="M6.4 10.6v5.2M9.2 12.2v5.2"/>',
  },
  mesh: {
    id: 'mesh',
    label: 'Mesh 设备',
    shortLabel: 'Mesh',
    tone: 'indigo',
    color: '#6366F1',
    inner:
      '<path fill="none" stroke="#6366F1" stroke-width="1.9" stroke-linecap="round" d="M12 5.8 5.8 17.6M12 5.8l6.2 11.8M6.8 18h10.4"/>' +
      '<circle cx="12" cy="5.5" r="2.7" fill="#6366F1"/>' +
      '<circle cx="5.5" cy="18" r="2.5" fill="#818CF8"/>' +
      '<circle cx="18.5" cy="18" r="2.5" fill="#818CF8"/>',
  },
};

function sanitizeClassName(raw) {
  return String(raw || 'os-brand-svg')
    .replace(/[^a-zA-Z0-9_\- ]+/g, '')
    .trim() || 'os-brand-svg';
}

function buildSvgMarkup(id, { size = 20, className = 'os-brand-svg' } = {}) {
  const entry = OS_CATALOG[id] || OS_CATALOG.linux;
  const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Math.round(Number(size)) : 20;
  const cls = sanitizeClassName(className);
  return `<svg width="${px}" height="${px}" class="${cls}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${entry.inner}</svg>`;
}

function buildMeta(id) {
  const entry = OS_CATALOG[id] || OS_CATALOG.linux;
  return {
    id: entry.id,
    label: entry.label,
    shortLabel: entry.shortLabel,
    tone: entry.tone,
    color: entry.color,
    svg: buildSvgMarkup(entry.id, { size: 20, className: 'os-brand-svg' }),
  };
}

/**
 * Match specific OS / distro rules in deterministic priority order.
 * Avoids false positives like `darwin` matching `win`, `search` matching `arch`, or `bios` matching `ios`.
 */
function matchSpecificOs(text) {
  if (!text) return '';

  // Network appliances / NAS / Specialized homelab OS
  if (/(?:^|[^a-z0-9])(openwrt|istoreos|istore|immortalwrt|lede)(?:[^a-z0-9]|$)|istoreos|openwrt|immortalwrt/.test(text)) {
    return 'openwrt';
  }
  if (/爱快|(?:^|[^a-z0-9])ikuai(?:[^a-z0-9]|$)|ikuai/.test(text)) {
    return 'ikuai';
  }
  if (/飞牛|(?:^|[^a-z0-9])(fnos|feiniu|trimos|trim)(?:[^a-z0-9]|$)|fnos|feiniu/.test(text)) {
    return 'fnos';
  }
  if (/群晖|(?:^|[^a-z0-9])(synology|dsm|ds920|ds923|ds220|ds224|ds423|ds723|ds1522|ds1621)(?:[^a-z0-9]|$)|synology/.test(text)) {
    return 'synology';
  }
  if (/(?:^|[^a-z0-9])(homeassistant|home-assistant|hassio|haos|hass)(?:[^a-z0-9]|$)|homeassistant/.test(text)) {
    return 'homeassistant';
  }

  // Proxmox vs proxmox-debian
  if (/proxmox-debian/.test(text)) {
    return 'debian';
  }
  if (/(?:^|[^a-z0-9])(proxmox|pve-host|pve-node)(?:[^a-z0-9]|$)|proxmox/.test(text)) {
    return 'proxmox';
  }

  // Specific Linux distros
  if (/ubuntu/.test(text)) {
    return 'ubuntu';
  }
  if (/debian|(?:^|[^a-z0-9])pve(?:[^a-z0-9]|$)/.test(text)) {
    return 'debian';
  }
  if (/(?:^|[^a-z0-9])alpine(?:[^a-z0-9]|$)|alpinelinux/.test(text)) {
    return 'alpine';
  }
  if (/(?:^|[^a-z0-9])(arch|archlinux|manjaro)(?:[^a-z0-9]|$)|archlinux|manjaro/.test(text)) {
    return 'arch';
  }
  if (/(?:^|[^a-z0-9])(centos|rocky|rockylinux|alma|almalinux|rhel|redhat)(?:[^a-z0-9]|$)|centos|rockylinux|almalinux|redhat/.test(text)) {
    return 'centos';
  }
  if (/fedora/.test(text)) {
    return 'fedora';
  }

  // BSD family
  if (/freebsd|opnsense|pfsense|truenas/.test(text)) {
    return 'freebsd';
  }

  // Apple platforms (check BEFORE windows so `darwin` never matches `win`)
  if (/macos|darwin|macbook|imac|mac-mini|mac-studio|macmini|macstudio|mac-pro|(?:^|[^a-z0-9])(osx|mbp)(?:[^a-z0-9]|$)/.test(text)) {
    return 'macos';
  }
  if (/iphone|ipad|ipados|(?:^|[^a-z0-9])ios(?:[^a-z0-9]|$)/.test(text)) {
    return 'ios';
  }

  // Android devices
  if (/android|xiaomi|huawei|oneplus|samsung|(?:^|[^a-z0-9])(pixel|oppo|vivo)(?:[^a-z0-9]|$)/.test(text)) {
    return 'android';
  }

  // Windows (explicit OS, PVE ostype codes, desktop-*, workstation, surface)
  if (/windows|(?:^|[^a-z0-9])(win11|win10|win8|win7|w2k\d*|wxp|wvista|win|surface|workstation)(?:[^a-z0-9]|$)|(?:^|[^a-z0-9])desktop-/.test(text)) {
    return 'windows';
  }

  // Container / orchestration platforms
  if (/(?:^|[^a-z0-9])(docker|k8s|k3s|podman)(?:[^a-z0-9]|$)|docker/.test(text)) {
    return 'docker';
  }

  return '';
}

function matchGenericLinux(text) {
  if (!text) return false;
  return /(?:^|[^a-z0-9])(l26|l24|linux|solaris|other|vps|server|beijing|hong-kong|hongkong|tokyo|silicon-valley|singapore|frankfurt|net-core)(?:[^a-z0-9]|$)|linux|beijing|hong-kong|tokyo|silicon-valley|net-core/.test(
    text
  );
}

/**
 * Detect real OS / system brand metadata from structured OS fields and hostname/tag hints.
 *
 * @param {object} input
 * @returns {{ id: string, label: string, shortLabel: string, tone: string, color: string, svg: string }}
 */
export function detectSystemOsMeta({
  os = '',
  ostype = '',
  distro = '',
  name = '',
  givenName = '',
  type = '',
  tags = [],
  hasRoutes = false,
} = {}) {
  const normType = String(type || '').trim().toLowerCase();
  const explicitText = [distro, os, ostype]
    .filter(Boolean)
    .map((v) => String(v).trim().toLowerCase())
    .join(' ');

  const tagList = Array.isArray(tags)
    ? tags
    : typeof tags === 'string'
      ? tags.split(/[;,\s]+/)
      : [];

  const hintText = [name, givenName, ...tagList]
    .filter(Boolean)
    .map((v) => String(v).trim().toLowerCase())
    .join(' ');

  // 1. Explicit distro / specific OS in OS metadata fields first
  const fromExplicit = matchSpecificOs(explicitText);
  if (fromExplicit) {
    return buildMeta(fromExplicit);
  }

  // 2. Explicit distro / specific OS in name, givenName, or tags
  //    (e.g. Headscale reports generic `os: 'linux'` on `istoreos` or `ubuntu-hk-edge02`,
  //     or PVE reports `ostype: 'l26'` on `fnos` or `ubuntu` VM)
  const fromHints = matchSpecificOs(hintText);
  if (fromHints) {
    return buildMeta(fromHints);
  }

  // 3. PVE generic ostype codes (`l26`, `l24`, `solaris`, `other`) or explicit generic Linux
  if (matchGenericLinux(explicitText)) {
    return buildMeta('linux');
  }

  // 4. Generic Linux / server location hints in name/tags
  if (matchGenericLinux(hintText)) {
    return buildMeta('linux');
  }

  // 5. Fallback by workload type & routing role
  if (normType === 'lxc') {
    return buildMeta('lxc');
  }
  if (normType === 'pve' || normType === 'pve-host' || normType === 'node') {
    return buildMeta('proxmox');
  }
  if (hasRoutes) {
    if (/(?:^|[^a-z0-9])(router|gateway|gw|wrt)(?:[^a-z0-9]|$)/.test(hintText)) {
      return buildMeta('openwrt');
    }
    return buildMeta('linux');
  }
  if (normType === 'qemu' || normType === 'vm' || normType === 'vps' || normType === 'server') {
    return buildMeta('linux');
  }

  return buildMeta('mesh');
}

/**
 * Render crisp inline brand SVG with explicit width & height attributes.
 * Accepts either the meta object from detectSystemOsMeta(), a raw input object, or an OS id string.
 */
export function renderOsIconSvg(metaOrInput, { size = 20, className = 'os-brand-svg' } = {}) {
  let id = '';
  if (typeof metaOrInput === 'string') {
    const key = metaOrInput.trim().toLowerCase();
    id = OS_CATALOG[key] ? key : detectSystemOsMeta({ os: key, name: key }).id;
  } else if (metaOrInput && typeof metaOrInput === 'object') {
    if (typeof metaOrInput.id === 'string' && OS_CATALOG[metaOrInput.id]) {
      id = metaOrInput.id;
    } else {
      id = detectSystemOsMeta(metaOrInput).id;
    }
  } else {
    id = 'linux';
  }
  return buildSvgMarkup(id, { size, className });
}
