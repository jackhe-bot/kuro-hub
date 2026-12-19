/**
 * Kuro Hub — Zero-Dependency, 100% CSP-Safe Offline Mermaid Diagram Renderer
 * Supports:
 *   - flowchart / graph (TD, TB, LR, RL, BT) with [], (), ([]), {}, {{}}, [()], (()), labeled edges, <br/> multiline labels
 *   - sequenceDiagram (participants, solid/dashed arrows, notes)
 *   - stateDiagram / stateDiagram-v2 ([*] start/end, states, transitions)
 *
 * Strictly zero external CDN, zero innerHTML script execution, light & dark theme adaptive.
 */

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanLabelLines(raw) {
  const s = String(raw || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\\n/g, '\n');
  const lines = s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length ? lines : [''];
}

function estimateTextWidth(lines, fontSize = 13) {
  let maxW = 0;
  for (const line of lines) {
    let w = 0;
    for (const ch of line) {
      w += ch.charCodeAt(0) > 127 ? fontSize * 1.05 : fontSize * 0.62;
    }
    if (w > maxW) maxW = w;
  }
  return maxW;
}

function parseNodeToken(rawToken) {
  const tok = String(rawToken || '').trim();
  if (!tok) return null;

  // Match shapes: id[...], id(...), id([...]), id{...}, id{{...}}, id((...)), id[(...)]
  const patterns = [
    { re: /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\(\[([\s\S]+?)\]\)$/, shape: 'stadium' },
    { re: /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\(\(([\s\S]+?)\)\)$/, shape: 'circle' },
    { re: /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\[\(([\s\S]+?)\)\]$/, shape: 'cylinder' },
    { re: /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\{\{([\s\S]+?)\}\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\{([\s\S]+?)\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\[([\s\S]+?)\]$/, shape: 'rect' },
    { re: /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\(([\s\S]+?)\)$/, shape: 'round' },
    { re: /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)$/, shape: 'rect' },
  ];

  for (const p of patterns) {
    const m = tok.match(p.re);
    if (m) {
      const id = m[1];
      const label = m[2] !== undefined ? m[2] : id;
      return { id, label, shape: p.shape, hasExplicitLabel: m[2] !== undefined };
    }
  }
  return null;
}

function renderFlowchartSvg(source) {
  const rawLines = String(source || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));

  if (rawLines.length < 2) return '';
  const headerMatch = rawLines[0].match(/^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i);
  if (!headerMatch) return '';
  const dir = headerMatch[1].toUpperCase();
  const isHorizontal = dir === 'LR' || dir === 'RL';
  const isReversed = dir === 'BT' || dir === 'RL';

  const nodes = new Map();
  const edges = [];

  const upsertNode = (parsed) => {
    if (!parsed || !parsed.id) return null;
    const prev = nodes.get(parsed.id);
    if (!prev) {
      nodes.set(parsed.id, {
        id: parsed.id,
        label: parsed.label,
        shape: parsed.shape,
        hasExplicitLabel: parsed.hasExplicitLabel,
      });
    } else if (parsed.hasExplicitLabel && !prev.hasExplicitLabel) {
      prev.label = parsed.label;
      prev.shape = parsed.shape;
      prev.hasExplicitLabel = true;
    }
    return nodes.get(parsed.id);
  };

  // Edge split regex supporting: -->, ---, -.->, ==>, -->|label|, -- label -->
  const edgeRe = /\s*(?:--\s+([^-\r\n>]+?)\s+-->|(-->|==>|-\.->|---)\s*(?:\|([^|]+)\|)?)\s*/;

  for (let i = 1; i < rawLines.length; i += 1) {
    const line = rawLines[i].replace(/;\s*$/, '').trim();
    if (!line || /^(?:subgraph|end|style|classDef|class|linkStyle|click|direction)\b/i.test(line)) {
      continue;
    }

    // Handle chained edges like A --> B --> C by iterative splitting
    let remaining = line;
    let prevNodeId = '';
    let matchedAnyEdge = false;
    let safety = 0;

    while (remaining && safety < 12) {
      safety += 1;
      const m = edgeRe.exec(remaining);
      if (!m) break;
      matchedAnyEdge = true;
      const leftStr = remaining.slice(0, m.index).trim();
      const arrowToken = m[2] || '-->';
      const edgeLabel = String(m[1] || m[3] || '').trim();
      const rightAll = remaining.slice(m.index + m[0].length).trim();

      // Determine next split point in rightAll if chained
      const nextM = edgeRe.exec(rightAll);
      const rightStr = nextM ? rightAll.slice(0, nextM.index).trim() : rightAll;

      let fromId = prevNodeId;
      if (leftStr) {
        const leftParsed = parseNodeToken(leftStr);
        if (leftParsed) {
          upsertNode(leftParsed);
          fromId = leftParsed.id;
        }
      }
      const rightParsed = parseNodeToken(rightStr);
      if (rightParsed) {
        upsertNode(rightParsed);
        if (fromId) {
          edges.push({
            from: fromId,
            to: rightParsed.id,
            label: edgeLabel,
            dashed: arrowToken === '-.->',
            thick: arrowToken === '==>',
          });
        }
        prevNodeId = rightParsed.id;
      }

      if (nextM) {
        remaining = rightAll.slice(nextM.index);
      } else {
        break;
      }
    }

    if (!matchedAnyEdge) {
      const solo = parseNodeToken(line);
      if (solo) upsertNode(solo);
    }
  }

  if (nodes.size === 0) return '';

  // Compute node dimensions
  const nodeList = [...nodes.values()];
  for (const n of nodeList) {
    const lines = cleanLabelLines(n.label);
    n.lines = lines;
    const textW = estimateTextWidth(lines, 13);
    if (n.shape === 'diamond') {
      n.w = Math.max(118, Math.min(260, Math.ceil(textW + 52)));
      n.h = Math.max(58, lines.length * 18 + 30);
    } else {
      n.w = Math.max(108, Math.min(270, Math.ceil(textW + 34)));
      n.h = Math.max(42, lines.length * 18 + 20);
    }
  }

  // Topological rank assignment (cycle-safe BFS / Kahn relaxation)
  const rank = new Map(nodeList.map((n) => [n.id, 0]));
  const inDeg = new Map(nodeList.map((n) => [n.id, 0]));
  const outAdj = new Map(nodeList.map((n) => [n.id, []]));
  for (const e of edges) {
    if (e.from === e.to) continue;
    if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
    outAdj.get(e.from).push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
  }

  const queue = [];
  for (const n of nodeList) {
    if ((inDeg.get(n.id) || 0) === 0) queue.push(n.id);
  }
  if (queue.length === 0 && nodeList.length > 0) queue.push(nodeList[0].id);

  const visitedCount = new Map();
  let head = 0;
  while (head < queue.length && head < nodeList.length * 6) {
    const u = queue[head++];
    const uRank = rank.get(u) || 0;
    for (const v of outAdj.get(u) || []) {
      const seen = (visitedCount.get(`${u}->${v}`) || 0) + 1;
      if (seen > 2) continue;
      visitedCount.set(`${u}->${v}`, seen);
      const nextRank = uRank + 1;
      if (nextRank > (rank.get(v) || 0) && nextRank <= nodeList.length) {
        rank.set(v, nextRank);
        queue.push(v);
      }
    }
  }

  let maxRank = 0;
  for (const r of rank.values()) {
    if (r > maxRank) maxRank = r;
  }
  if (isReversed) {
    for (const [id, r] of rank.entries()) {
      rank.set(id, maxRank - r);
    }
  }

  const layers = new Map();
  for (const n of nodeList) {
    const r = rank.get(n.id) || 0;
    if (!layers.has(r)) layers.set(r, []);
    layers.get(r).push(n);
  }

  const sortedRanks = [...layers.keys()].sort((a, b) => a - b);
  const PAD_X = 32;
  const PAD_Y = 28;
  const GAP_PRIMARY = isHorizontal ? 68 : 54;
  const GAP_CROSS = isHorizontal ? 34 : 36;

  // Compute coordinates
  const layerSizes = new Map();
  let maxCrossSpan = 0;
  for (const r of sortedRanks) {
    const grp = layers.get(r);
    const primarySize = Math.max(...grp.map((n) => (isHorizontal ? n.w : n.h)));
    const crossSpan =
      grp.reduce((sum, n) => sum + (isHorizontal ? n.h : n.w), 0) +
      Math.max(0, grp.length - 1) * GAP_CROSS;
    layerSizes.set(r, { primarySize, crossSpan });
    if (crossSpan > maxCrossSpan) maxCrossSpan = crossSpan;
  }

  let cursorPrimary = isHorizontal ? PAD_X : PAD_Y;
  for (const r of sortedRanks) {
    const grp = layers.get(r);
    const { primarySize, crossSpan } = layerSizes.get(r);
    let cursorCross = (isHorizontal ? PAD_Y : PAD_X) + (maxCrossSpan - crossSpan) / 2;
    for (const n of grp) {
      if (isHorizontal) {
        n.x = cursorPrimary + (primarySize - n.w) / 2;
        n.y = cursorCross;
        cursorCross += n.h + GAP_CROSS;
      } else {
        n.x = cursorCross;
        n.y = cursorPrimary + (primarySize - n.h) / 2;
        cursorCross += n.w + GAP_CROSS;
      }
      n.cx = n.x + n.w / 2;
      n.cy = n.y + n.h / 2;
    }
    cursorPrimary += primarySize + GAP_PRIMARY;
  }

  const svgW = Math.max(
    320,
    Math.ceil(isHorizontal ? cursorPrimary - GAP_PRIMARY + PAD_X : maxCrossSpan + PAD_X * 2)
  );
  const svgH = Math.max(
    180,
    Math.ceil(isHorizontal ? maxCrossSpan + PAD_Y * 2 : cursorPrimary - GAP_PRIMARY + PAD_Y)
  );

  const markerId = `mmd-arr-${Math.random().toString(36).slice(2, 8)}`;
  const edgesSvg = edges
    .map((e) => {
      const a = nodes.get(e.from);
      const b = nodes.get(e.to);
      if (!a || !b) return '';
      let x1;
      let y1;
      let x2;
      let y2;
      let d;
      if (isHorizontal) {
        const forward = b.cx >= a.cx;
        x1 = forward ? a.x + a.w : a.x;
        y1 = a.cy;
        x2 = forward ? b.x : b.x + b.w;
        y2 = b.cy;
        const dx = Math.max(24, Math.abs(x2 - x1) * 0.45);
        d = `M ${x1} ${y1} C ${forward ? x1 + dx : x1 - dx} ${y1}, ${forward ? x2 - dx : x2 + dx} ${y2}, ${x2} ${y2}`;
      } else {
        const forward = b.cy >= a.cy;
        x1 = a.cx;
        y1 = forward ? a.y + a.h : a.y;
        x2 = b.cx;
        y2 = forward ? b.y : b.y + b.h;
        const dy = Math.max(22, Math.abs(y2 - y1) * 0.45);
        d = `M ${x1} ${y1} C ${x1} ${forward ? y1 + dy : y1 - dy}, ${x2} ${forward ? y2 - dy : y2 + dy}, ${x2} ${y2}`;
      }
      const dashAttr = e.dashed ? ' stroke-dasharray="5 4"' : '';
      const widthAttr = e.thick ? '2.4' : '1.65';

      let labelSvg = '';
      if (e.label) {
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const cleanLbl = e.label.replace(/<br\s*\/?>/gi, ' ').trim();
        const lw = Math.max(36, Math.ceil(estimateTextWidth([cleanLbl], 11) + 14));
        labelSvg = `
          <rect class="mmd-edge-bg" x="${mx - lw / 2}" y="${my - 10}" width="${lw}" height="20" rx="6" />
          <text class="mmd-edge-txt" x="${mx}" y="${my + 3.5}" text-anchor="middle">${escXml(cleanLbl)}</text>
        `;
      }
      return `<path class="mmd-edge" d="${d}" fill="none" stroke-width="${widthAttr}"${dashAttr} marker-end="url(#${markerId})" />${labelSvg}`;
    })
    .join('');

  const nodesSvg = nodeList
    .map((n) => {
      let shapeSvg = '';
      if (n.shape === 'diamond') {
        const pts = `${n.cx},${n.y} ${n.x + n.w},${n.cy} ${n.cx},${n.y + n.h} ${n.x},${n.cy}`;
        shapeSvg = `<polygon class="mmd-node-shape is-decision" points="${pts}" />`;
      } else if (n.shape === 'stadium') {
        shapeSvg = `<rect class="mmd-node-shape is-stadium" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${n.h / 2}" />`;
      } else if (n.shape === 'circle') {
        const r = Math.max(n.w, n.h) / 2;
        shapeSvg = `<circle class="mmd-node-shape" cx="${n.cx}" cy="${n.cy}" r="${Math.min(r, 42)}" />`;
      } else {
        const rx = n.shape === 'round' ? 14 : 10;
        shapeSvg = `<rect class="mmd-node-shape" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${rx}" />`;
      }

      const lineH = 17;
      const startY = n.cy - ((n.lines.length - 1) * lineH) / 2 + 4.5;
      const textSvg = n.lines
        .map(
          (ln, idx) =>
            `<text class="mmd-node-txt" x="${n.cx}" y="${startY + idx * lineH}" text-anchor="middle">${escXml(ln)}</text>`
        )
        .join('');
      return `<g class="mmd-node">${shapeSvg}${textSvg}</g>`;
    })
    .join('');

  return `
    <svg class="ac-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Mermaid 流程图">
      <defs>
        <marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M 1 1.5 L 9 5 L 1 8.5 z" class="mmd-arrow-head" />
        </marker>
      </defs>
      <g class="mmd-edges">${edgesSvg}</g>
      <g class="mmd-nodes">${nodesSvg}</g>
    </svg>
  `.trim();
}

function renderSequenceSvg(source) {
  const rawLines = String(source || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));
  if (rawLines.length < 2 || !/^sequenceDiagram\b/i.test(rawLines[0])) return '';

  const participants = [];
  const pMap = new Map();
  const ensureP = (id, label = '') => {
    const cleanId = String(id || '').trim();
    if (!cleanId) return;
    if (!pMap.has(cleanId)) {
      const obj = { id: cleanId, label: label || cleanId };
      pMap.set(cleanId, obj);
      participants.push(obj);
    } else if (label) {
      pMap.get(cleanId).label = label;
    }
  };

  const messages = [];
  for (let i = 1; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const pMatch = line.match(/^(?:participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i);
    if (pMatch) {
      ensureP(pMatch[1], pMatch[2] ? pMatch[2].trim() : pMatch[1]);
      continue;
    }
    const msgMatch = line.match(/^([^\s:-]+)\s*(-->>|->>|-->|->)\s*([^\s:]+)\s*:\s*(.*)$/);
    if (msgMatch) {
      ensureP(msgMatch[1]);
      ensureP(msgMatch[3]);
      messages.push({
        from: msgMatch[1],
        arrow: msgMatch[2],
        to: msgMatch[3],
        text: msgMatch[4].trim(),
        dashed: msgMatch[2].startsWith('--'),
      });
    }
  }

  if (participants.length === 0 || messages.length === 0) return '';

  const COL_W = 164;
  const PAD_X = 30;
  const TOP_Y = 20;
  const BOX_H = 36;
  const ROW_H = 44;
  const svgW = Math.max(360, participants.length * COL_W + PAD_X * 2);
  const svgH = TOP_Y + BOX_H + messages.length * ROW_H + 56;
  const markerId = `mmd-seq-${Math.random().toString(36).slice(2, 8)}`;

  const xById = new Map();
  const headerSvg = participants
    .map((p, idx) => {
      const cx = PAD_X + idx * COL_W + COL_W / 2;
      xById.set(p.id, cx);
      const bw = Math.min(144, Math.max(84, Math.ceil(estimateTextWidth([p.label], 12.5) + 24)));
      const lineTop = TOP_Y + BOX_H;
      const lineBot = svgH - 22;
      return `
        <line class="mmd-seq-life" x1="${cx}" y1="${lineTop}" x2="${cx}" y2="${lineBot}" stroke-dasharray="4 4" />
        <rect class="mmd-node-shape" x="${cx - bw / 2}" y="${TOP_Y}" width="${bw}" height="${BOX_H}" rx="9" />
        <text class="mmd-node-txt" x="${cx}" y="${TOP_Y + 22.5}" text-anchor="middle">${escXml(p.label)}</text>
      `;
    })
    .join('');

  const msgsSvg = messages
    .map((m, idx) => {
      const y = TOP_Y + BOX_H + 30 + idx * ROW_H;
      const x1 = xById.get(m.from) ?? 80;
      const x2 = xById.get(m.to) ?? 200;
      const dash = m.dashed ? ' stroke-dasharray="5 4"' : '';
      if (x1 === x2) {
        return `
          <path class="mmd-edge" d="M ${x1} ${y - 8} C ${x1 + 42} ${y - 8}, ${x1 + 42} ${y + 12}, ${x1 + 2} ${y + 12}" fill="none" stroke-width="1.6"${dash} marker-end="url(#${markerId})" />
          <text class="mmd-edge-txt" x="${x1 + 46}" y="${y + 4}" text-anchor="start">${escXml(m.text)}</text>
        `;
      }
      const midX = (x1 + x2) / 2;
      return `
        <line class="mmd-edge" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke-width="1.65"${dash} marker-end="url(#${markerId})" />
        <text class="mmd-edge-txt" x="${midX}" y="${y - 7}" text-anchor="middle">${escXml(m.text)}</text>
      `;
    })
    .join('');

  return `
    <svg class="ac-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Mermaid 时序图">
      <defs>
        <marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M 1 1.5 L 9 5 L 1 8.5 z" class="mmd-arrow-head" />
        </marker>
      </defs>
      ${headerSvg}
      ${msgsSvg}
    </svg>
  `.trim();
}

export function renderMermaidToSvg(source) {
  const clean = String(source || '').trim();
  if (!clean) return '';
  if (/^(?:flowchart|graph)\s+(?:TD|TB|BT|LR|RL)\b/i.test(clean)) {
    return renderFlowchartSvg(clean);
  }
  if (/^sequenceDiagram\b/i.test(clean)) {
    return renderSequenceSvg(clean);
  }
  if (/^stateDiagram(?:-v2)?\b/i.test(clean)) {
    const converted = clean
      .replace(/^stateDiagram(?:-v2)?/i, 'flowchart TD')
      .replace(/\[\*\]/g, 'StartEnd([起止])')
      .replace(/\s*-->\s*([^:\r\n]+?)\s*:\s*([^\r\n]+)/g, ' -->|$2| $1');
    return renderFlowchartSvg(converted);
  }
  return '';
}

const mermaidSourceRegistry = new Map();
let mermaidSeq = 0;

export function renderMermaidCardHtml(source) {
  const svg = renderMermaidToSvg(source);
  if (!svg) return '';
  const key = `mmd_${++mermaidSeq}_${Math.random().toString(36).slice(2, 6)}`;
  mermaidSourceRegistry.set(key, { source: String(source || ''), svg });
  if (mermaidSourceRegistry.size > 200) {
    const firstKey = mermaidSourceRegistry.keys().next().value;
    if (firstKey) mermaidSourceRegistry.delete(firstKey);
  }
  const typeLabel = /^sequenceDiagram\b/i.test(String(source || '').trim())
    ? '时序图'
    : /^stateDiagram/i.test(String(source || '').trim())
      ? '状态图'
      : '流程图';

  return `
    <div class="ac-mermaid-card" data-mermaid-card="${escXml(key)}">
      <div class="ac-mermaid-bar">
        <div class="ac-mermaid-bar-l">
          <span class="ac-mermaid-badge">Mermaid · ${typeLabel}</span>
        </div>
        <div class="ac-mermaid-bar-r">
          <button type="button" class="ac-html-act-btn active" data-mmd-mode="${escXml(key)}" data-mode="diagram">图表</button>
          <button type="button" class="ac-html-act-btn" data-mmd-mode="${escXml(key)}" data-mode="source">源码</button>
          <button type="button" class="ac-html-act-btn" data-mmd-dl="${escXml(key)}" title="下载 SVG 矢量图">⬇ SVG</button>
          <button type="button" class="ac-html-act-btn" data-mmd-copy="${escXml(key)}" title="复制 Mermaid 源码">复制</button>
        </div>
      </div>
      <div class="ac-mermaid-stage" data-mmd-stage="${escXml(key)}">${svg}</div>
      <pre class="ac-mermaid-src mono" data-mmd-src="${escXml(key)}" hidden><code>${escXml(source)}</code></pre>
    </div>
  `.trim();
}

export function hydrateMermaidCards(scopeEl, { toast = null } = {}) {
  if (!scopeEl) return;

  scopeEl.querySelectorAll('[data-mmd-mode]').forEach((btn) => {
    if (btn.dataset.mmdBound) return;
    btn.dataset.mmdBound = '1';
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-mmd-mode') || '';
      const mode = btn.getAttribute('data-mode') === 'source' ? 'source' : 'diagram';
      const card = btn.closest('[data-mermaid-card]');
      if (!card) return;
      const stage = card.querySelector('[data-mmd-stage]');
      const src = card.querySelector('[data-mmd-src]');
      if (stage) stage.hidden = mode === 'source';
      if (src) src.hidden = mode !== 'source';
      card.querySelectorAll('[data-mmd-mode]').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-mode') === mode);
      });
    });
  });

  scopeEl.querySelectorAll('[data-mmd-copy]').forEach((btn) => {
    if (btn.dataset.mmdBound) return;
    btn.dataset.mmdBound = '1';
    btn.addEventListener('click', async () => {
      const key = btn.getAttribute('data-mmd-copy') || '';
      const entry = mermaidSourceRegistry.get(key);
      const txt = entry?.source || btn.closest('[data-mermaid-card]')?.querySelector('[data-mmd-src]')?.textContent || '';
      if (!txt) return;
      try {
        await navigator.clipboard.writeText(txt);
        const orig = btn.textContent;
        btn.textContent = '已复制 ✓';
        setTimeout(() => { btn.textContent = orig; }, 1400);
      } catch {
        toast?.('复制失败', 'warn');
      }
    });
  });

  scopeEl.querySelectorAll('[data-mmd-dl]').forEach((btn) => {
    if (btn.dataset.mmdBound) return;
    btn.dataset.mmdBound = '1';
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-mmd-dl') || '';
      const card = btn.closest('[data-mermaid-card]');
      const svgEl = card?.querySelector('svg.ac-mermaid-svg');
      if (!svgEl) return;
      const clone = svgEl.cloneNode(true);
      const isDark = document.documentElement.dataset.theme === 'dark';
      const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      styleEl.textContent = isDark
        ? 'svg{background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,sans-serif}.mmd-node-shape{fill:#1e293b;stroke:#334155;stroke-width:1.4}.mmd-node-shape.is-decision{fill:#1e293b;stroke:#60a5fa}.mmd-node-txt{fill:#e2e8f0;font-size:13px}.mmd-edge{stroke:#64748b}.mmd-arrow-head{fill:#64748b}.mmd-edge-bg{fill:#0f172a;stroke:#334155}.mmd-edge-txt{fill:#cbd5e1;font-size:11px}.mmd-seq-life{stroke:#475569}'
        : 'svg{background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,sans-serif}.mmd-node-shape{fill:#f8fafc;stroke:#cbd5e1;stroke-width:1.4}.mmd-node-shape.is-decision{fill:#eff6ff;stroke:#3b82f6}.mmd-node-txt{fill:#0f172a;font-size:13px}.mmd-edge{stroke:#64748b}.mmd-arrow-head{fill:#64748b}.mmd-edge-bg{fill:#ffffff;stroke:#e2e8f0}.mmd-edge-txt{fill:#475569;font-size:11px}.mmd-seq-life{stroke:#cbd5e1}';
      clone.insertBefore(styleEl, clone.firstChild);
      const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mermaid-${Date.now()}.svg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  });
}
