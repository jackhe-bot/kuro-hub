/**
 * Shared iOS Frosted Glass Searchable Grouped Select.
 * Preserves original native <select> as the authoritative form source (FormData/change/invalid/reset).
 * Supports <optgroup>, instant keyword search (>= 8 options or data-searchable="true"),
 * role avatars (data-avatar / data-avatar-text / data-avatar-bg / data-sublabel), and keyboard nav.
 */
let installed = false;
let sequence = 0;
let current = null;
const controls = new WeakMap();

function isSafeAvatarUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url || /[\x00-\x1f\x7f]/.test(url)) return false;
  return (
    url.startsWith('/') ||
    url.startsWith('./') ||
    url.startsWith('../') ||
    /^https?:\/\//i.test(url) ||
    /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml|avif);/i.test(url) ||
    /^blob:/i.test(url)
  );
}

function extractOptionMeta(opt) {
  if (!opt) {
    return { avatar: '', avatarText: '', avatarBg: '', sublabel: '' };
  }
  return {
    avatar: String(opt.dataset?.avatar || '').trim(),
    avatarText: String(opt.dataset?.avatarText || '').trim(),
    avatarBg: String(opt.dataset?.avatarBg || '').trim(),
    sublabel: String(opt.dataset?.sublabel || '').trim(),
  };
}

function createAvatarNode({ avatar = '', avatarText = '', avatarBg = '', label = '' } = {}) {
  const hasAvatar = Boolean(avatar);
  const hasText = Boolean(avatarText);
  if (!hasAvatar && !hasText) return null;

  const wrap = document.createElement('span');
  wrap.className = 'unified-select-avatar';
  wrap.setAttribute('aria-hidden', 'true');
  if (avatarBg) {
    wrap.style.setProperty('--us-avatar-bg', avatarBg);
  }

  const fallbackText = (avatarText || String(label || '').trim().slice(0, 1) || '•').slice(0, 2);

  const applyFallback = () => {
    wrap.replaceChildren();
    wrap.classList.add('is-fallback');
    if (avatarBg) {
      wrap.classList.add('has-bg');
      wrap.style.background = avatarBg;
    }
    wrap.textContent = fallbackText;
  };

  if (hasAvatar && isSafeAvatarUrl(avatar)) {
    const img = document.createElement('img');
    img.className = 'unified-select-avatar-img';
    img.src = avatar;
    img.alt = '';
    img.width = 18;
    img.height = 18;
    img.setAttribute('width', '18');
    img.setAttribute('height', '18');
    img.decoding = 'async';
    img.addEventListener('error', applyFallback, { once: true });
    wrap.append(img);
  } else {
    applyFallback();
  }

  return wrap;
}

export function installUnifiedSelects() {
  if (installed) return;
  installed = true;

  const close = () => {
    if (!current) return;
    current.trigger.setAttribute('aria-expanded', 'false');
    current.menu.remove();
    current = null;
  };

  function position() {
    if (!current) return;
    const { trigger, menu } = current;
    if (!trigger.isConnected) {
      close();
      return;
    }
    const r = trigger.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) {
      close();
      return;
    }
    const width = Math.min(window.innerWidth - 16, Math.max(r.width, 210));
    menu.style.zIndex = '10080';
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;

    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const openUp = below < 180 && above > below;
    const maxH = Math.max(120, Math.min(340, openUp ? above : below));
    menu.style.maxHeight = `${maxH}px`;

    const measuredH = menu.getBoundingClientRect().height || menu.scrollHeight || maxH;
    const actualH = Math.min(measuredH, maxH);
    const top = openUp
      ? Math.max(8, r.top - actualH - 6)
      : Math.max(8, Math.min(window.innerHeight - actualH - 8, r.bottom + 6));
    menu.style.top = `${top}px`;
  }

  function collectItems(select) {
    const items = [];
    const optIndexMap = new Map();
    [...select.options].forEach((opt, idx) => optIndexMap.set(opt, idx));

    for (const child of select.children) {
      if (child.tagName === 'OPTGROUP') {
        const groupLabel = child.label || '';
        const groupDisabled = Boolean(child.disabled);
        const groupOpts = [];
        for (const opt of child.children) {
          if (opt.tagName !== 'OPTION') continue;
          groupOpts.push({
            index: optIndexMap.get(opt),
            label: opt.textContent || '',
            value: opt.value || '',
            disabled: Boolean(opt.disabled || groupDisabled),
            group: groupLabel,
            ...extractOptionMeta(opt),
          });
        }
        if (groupOpts.length) {
          items.push({ kind: 'group', label: groupLabel, options: groupOpts });
        }
      } else if (child.tagName === 'OPTION') {
        items.push({
          kind: 'option',
          index: optIndexMap.get(child),
          label: child.textContent || '',
          value: child.value || '',
          disabled: Boolean(child.disabled),
          group: '',
          ...extractOptionMeta(child),
        });
      }
    }
    return items;
  }

  function open(select, trigger) {
    if (select.disabled) return;
    if (current?.select === select) {
      close();
      return;
    }
    close();

    const menu = document.createElement('div');
    menu.className = 'unified-select-menu';
    menu.style.zIndex = '10080';
    menu.id = trigger.getAttribute('aria-controls');
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', trigger.getAttribute('aria-label') || '选择选项');

    const totalOpts = select.options.length;
    const hasGroups = Boolean(select.querySelector('optgroup'));
    const searchable =
      select.dataset.searchable === 'true' ||
      (select.dataset.searchable !== 'false' && (totalOpts >= 8 || hasGroups));

    let searchInput = null;
    if (searchable) {
      const searchWrap = document.createElement('div');
      searchWrap.className = 'unified-select-search-wrap';
      searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.className = 'unified-select-search';
      searchInput.placeholder = '输入关键词搜索选项…';
      searchInput.setAttribute('aria-label', '搜索下拉选项');
      searchWrap.append(searchInput);
      menu.append(searchWrap);
    }

    const listEl = document.createElement('div');
    listEl.className = 'unified-select-list';
    menu.append(listEl);

    const allItems = collectItems(select);

    const matchesQuery = (opt, q, groupLabel = '') =>
      opt.label.toLowerCase().includes(q) ||
      opt.value.toLowerCase().includes(q) ||
      (opt.sublabel && opt.sublabel.toLowerCase().includes(q)) ||
      (groupLabel && groupLabel.toLowerCase().includes(q));

    const renderOptions = (query = '') => {
      const q = String(query || '').trim().toLowerCase();
      listEl.innerHTML = '';
      let renderedCount = 0;

      const appendOptButton = (opt) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'unified-select-option';
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', String(opt.index === select.selectedIndex));
        b.disabled = opt.disabled;
        b.dataset.optionIndex = String(opt.index);

        const main = document.createElement('span');
        main.className = 'unified-select-option-main';

        const avatarNode = createAvatarNode(opt);
        if (avatarNode) main.append(avatarNode);

        const copy = document.createElement('span');
        copy.className = 'unified-select-option-text';

        const lbl = document.createElement('span');
        lbl.className = 'unified-select-option-label';
        lbl.textContent = opt.label;
        copy.append(lbl);

        if (opt.sublabel) {
          const sub = document.createElement('span');
          sub.className = 'unified-select-option-sublabel';
          sub.textContent = opt.sublabel;
          copy.append(sub);
        }

        main.append(copy);
        b.append(main);

        const check = document.createElement('span');
        check.className = 'unified-select-check';
        check.textContent = '✓';
        check.setAttribute('aria-hidden', 'true');
        b.append(check);

        b.addEventListener('click', () => {
          select.selectedIndex = opt.index;
          select.dispatchEvent(new Event('input', { bubbles: true }));
          select.dispatchEvent(new Event('change', { bubbles: true }));
          controls.get(select)?.sync();
          close();
          if (trigger.isConnected) trigger.focus();
        });
        listEl.append(b);
        renderedCount++;
      };

      for (const entry of allItems) {
        if (entry.kind === 'group') {
          const matched = q
            ? entry.options.filter((o) => matchesQuery(o, q, entry.label))
            : entry.options;
          if (!matched.length) continue;
          const gl = document.createElement('div');
          gl.className = 'unified-select-group';
          gl.textContent = entry.label;
          listEl.append(gl);
          matched.forEach(appendOptButton);
        } else {
          if (q && !matchesQuery(entry, q)) {
            continue;
          }
          appendOptButton(entry);
        }
      }

      if (renderedCount === 0) {
        const empty = document.createElement('div');
        empty.className = 'unified-select-empty';
        empty.textContent = '没有匹配的选项';
        listEl.append(empty);
      }
    };

    renderOptions('');
    document.body.append(menu);
    current = { select, trigger, menu };
    trigger.setAttribute('aria-expanded', 'true');
    position();

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        renderOptions(searchInput.value);
        position();
      });
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          listEl.querySelector('button:not(:disabled)')?.focus();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
          if (trigger.isConnected) trigger.focus();
        } else if (e.key === 'Enter') {
          const first = listEl.querySelector('button:not(:disabled)');
          if (first) {
            e.preventDefault();
            first.click();
          }
        }
      });
      searchInput.focus({ preventScroll: true });
    } else {
      const focus =
        listEl.querySelector('[aria-selected="true"]:not(:disabled)') ||
        listEl.querySelector('button:not(:disabled)');
      focus?.focus({ preventScroll: true });
      focus?.scrollIntoView({ block: 'nearest' });
    }

    listEl.addEventListener('keydown', (e) => {
      const options = [...listEl.querySelectorAll('button:not(:disabled)')];
      const i = options.indexOf(document.activeElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        if (trigger.isConnected) trigger.focus();
      } else if (e.key === 'Tab') {
        close();
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        if (!options.length) return;
        const nextIdx =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? options.length - 1
              : (i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        options[nextIdx]?.focus();
      } else if (e.key.length === 1 && !searchable) {
        const found = options.find((b) =>
          (b.querySelector('.unified-select-option-label')?.textContent || b.textContent)
            .toLowerCase()
            .startsWith(e.key.toLowerCase())
        );
        found?.focus();
      }
    });
  }

  function enhance(select) {
    if (select.multiple || select.hidden || select.size > 1 || select.dataset.nativeSelect === 'true') return;
    const existing = controls.get(select);
    if (existing) {
      existing.sync();
      return;
    }

    const wrap = document.createElement('span');
    wrap.className = 'unified-select';
    const isCompact =
      select.classList.contains('ac-compact-select') || select.classList.contains('ac-fe-sort-select');
    if (isCompact) {
      wrap.classList.add('unified-select-compact');
    } else if (
      select.closest('.field,.field-inline,.ac-sched-modal-form,.ac-sched-modal-dialog,.ac-vault-field') ||
      select.classList.contains('ac-input')
    ) {
      wrap.classList.add('unified-select-field');
    }
    select.before(wrap);
    wrap.append(select);
    select.classList.add('unified-select-native');
    select.setAttribute('aria-hidden', 'true');
    select.tabIndex = -1;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'unified-select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', `unified-select-options-${++sequence}`);

    const triggerInner = document.createElement('span');
    triggerInner.className = 'unified-select-trigger-inner';

    const text = document.createElement('span');
    text.className = 'unified-select-text';
    triggerInner.append(text);
    trigger.append(triggerInner);

    const arrow = document.createElement('span');
    arrow.className = 'unified-select-arrow';
    arrow.innerHTML =
      '<svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true"><path d="M2.75 4.5L6 7.75L9.25 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    arrow.setAttribute('aria-hidden', 'true');
    trigger.append(arrow);
    wrap.append(trigger);

    const label =
      select.getAttribute('aria-label') ||
      select.labels?.[0]?.textContent?.trim() ||
      select.closest('.field,.ac-vault-field')?.querySelector('label')?.textContent?.trim() ||
      select.name ||
      '选择选项';
    trigger.setAttribute('aria-label', label);

    let lastRenderSig = '';
    const sync = () => {
      const selectedOpt = select.selectedOptions?.[0] || select.options?.[select.selectedIndex] || null;
      const value = selectedOpt?.textContent || '请选择';
      const meta = extractOptionMeta(selectedOpt);
      const sig = `${value}\u0000${meta.avatar}\u0000${meta.avatarText}\u0000${meta.avatarBg}`;
      if (sig !== lastRenderSig) {
        lastRenderSig = sig;
        text.textContent = value;
        const prevAvatar = triggerInner.querySelector('.unified-select-avatar');
        if (prevAvatar) prevAvatar.remove();
        const nextAvatar = createAvatarNode({ ...meta, label: value });
        if (nextAvatar) {
          triggerInner.insertBefore(nextAvatar, text);
        }
      }
      trigger.disabled = select.disabled;
    };
    controls.set(select, { trigger, sync });
    sync();

    trigger.addEventListener('click', () => open(select, trigger));
    trigger.addEventListener('keydown', (e) => {
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        open(select, trigger);
      }
    });
    select.addEventListener('input', sync);
    select.addEventListener('change', sync);
    select.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      trigger.focus();
      open(select, trigger);
    });
    select.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      trigger.focus();
      open(select, trigger);
    });
    select.addEventListener('focus', () => trigger.focus());
    select.addEventListener('invalid', (e) => {
      e.preventDefault();
      trigger.focus();
      trigger.setAttribute('aria-invalid', 'true');
      trigger.title = select.validationMessage;
    });
    select.addEventListener('change', () => {
      trigger.removeAttribute('aria-invalid');
      trigger.removeAttribute('title');
    });
  }

  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches('select')) enhance(root);
    root.querySelectorAll?.('select').forEach(enhance);
  }

  scan(document.body);

  const observer = new MutationObserver((records) => {
    if (current && !current.trigger.isConnected) close();
    for (const r of records) {
      const s = r.target.closest?.('select');
      if (s) enhance(s);
      for (const node of r.addedNodes) scan(node);
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'disabled',
      'selected',
      'data-avatar',
      'data-avatar-text',
      'data-avatar-bg',
      'data-sublabel',
    ],
  });

  document.addEventListener('click', (e) => {
    const lbl = e.target?.closest?.('label[for]');
    if (lbl) {
      const forId = lbl.getAttribute('for');
      const targetEl = forId ? document.getElementById(forId) : null;
      const ctrl = targetEl && targetEl.tagName === 'SELECT' ? controls.get(targetEl) : null;
      if (ctrl) {
        e.preventDefault();
        ctrl.trigger.focus();
        open(targetEl, ctrl.trigger);
        return;
      }
    }
    if (current && !current.menu.contains(e.target) && !current.trigger.contains(e.target)) close();
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && current) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        const trigger = current.trigger;
        close();
        if (trigger?.isConnected) trigger.focus();
      }
    },
    true
  );
  document.addEventListener(
    'scroll',
    (e) => {
      if (current && !current.menu.contains(e.target)) {
        position();
      }
    },
    true
  );
  window.addEventListener('resize', () => {
    if (current) position();
  });
  document.addEventListener('reset', () => setTimeout(() => document.querySelectorAll('select').forEach(enhance), 0));
}
