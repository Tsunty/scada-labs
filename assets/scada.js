/* ==========================================================================
   Shared SCADA / HMI Utilities:
   - Theme Manager (Dark / Light)
   - Deterministic Mulberry32 PRNG (for reproducible A/B experiments)
   - HiDPI Multi-Series Real-Time Canvas Chart with Hover Crosshair
   - Event Log, A/B Comparison Renderer, CSV Exporter & Loop-Strip Highlight
   ========================================================================== */

(function (global) {
  'use strict';

  /* ---------- Theme Management ---------- */
  const THEME_KEY = 'scada_theme_v1';

  function getTheme() {
    return document.documentElement.getAttribute('data-theme') || 'dark';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch (_) {}
    const btn = document.getElementById('themeToggle');
    if (btn) {
      btn.textContent = theme === 'dark' ? '☀ Светлая' : '☾ Тёмная';
    }
    window.dispatchEvent(new CustomEvent('scada-theme-change', { detail: theme }));
  }

  function initTheme() {
    let saved = 'dark';
    try {
      const v = localStorage.getItem(THEME_KEY);
      if (v === 'light' || v === 'dark') saved = v;
    } catch (_) {}
    applyTheme(saved);
    const btn = document.getElementById('themeToggle');
    if (btn) {
      btn.addEventListener('click', () => {
        applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
      });
    }
  }

  /* ---------- Deterministic Seeded PRNG (Mulberry32) ---------- */
  function createPRNG(seed) {
    let a = (seed >>> 0) || 1;
    return function next() {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---------- Moving Average Filter (Sensor Noise Smoothing) ---------- */
  class MovingAverage {
    constructor(windowSize) {
      this.size = Math.max(1, windowSize || 3);
      this.buf = [];
    }
    push(val) {
      this.buf.push(val);
      if (this.buf.length > this.size) this.buf.shift();
      return this.value;
    }
    get value() {
      if (!this.buf.length) return 0;
      return this.buf.reduce((a, b) => a + b, 0) / this.buf.length;
    }
    reset() {
      this.buf = [];
    }
  }

  /* ---------- HiDPI Canvas Sizing Helper ---------- */
  function prepareCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(100, Math.round(rect.width));
    const h = Math.max(80, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  /* ---------- Multi-Series Real-Time SCADA Chart ---------- */
  class ScadaChart {
    /**
     * @param {HTMLCanvasElement} canvas
     * @param {Object} opts
     *   series: [{ key, label, color, dashed, fill, unit, axis: 'left'|'right' }]
     *   maxPoints: number (default 120)
     *   leftRange: [min, max] | null
     *   rightRange: [min, max] | null
     *   thresholds: [{ value, label, color, axis }]
     */
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.opts = Object.assign({
        series: [],
        maxPoints: 120,
        leftRange: [0, 100],
        rightRange: null,
        thresholds: []
      }, opts);
      this.data = [];
      this.hoverIdx = -1;

      this.canvas.addEventListener('mousemove', (e) => {
        if (!this.data.length) return;
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const padL = 44;
        const padR = this.opts.rightRange ? 44 : 16;
        const plotW = Math.max(10, rect.width - padL - padR);
        const rel = (x - padL) / plotW;
        if (rel < 0 || rel > 1) {
          this.hoverIdx = -1;
        } else {
          this.hoverIdx = Math.min(this.data.length - 1, Math.max(0, Math.round(rel * (this.data.length - 1))));
        }
        this.draw();
      });

      this.canvas.addEventListener('mouseleave', () => {
        this.hoverIdx = -1;
        this.draw();
      });

      window.addEventListener('resize', () => this.draw());
      window.addEventListener('scada-theme-change', () => this.draw());
    }

    push(point) {
      this.data.push(point);
      if (this.data.length > this.opts.maxPoints) {
        this.data.shift();
      }
    }

    clear() {
      this.data = [];
      this.hoverIdx = -1;
      this.draw();
    }

    draw() {
      const { ctx, w, h } = prepareCanvas(this.canvas);
      const isLight = getTheme() === 'light';
      const bg = cssVar('--canvas-bg') || (isLight ? '#f8fafd' : '#0b1320');
      const gridCol = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)';
      const textCol = cssVar('--text-muted') || '#8ea4c2';

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      const padL = 44;
      const padR = this.opts.rightRange ? 44 : 16;
      const padT = 16;
      const padB = 26;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;

      const [lMin, lMax] = this.opts.leftRange || [0, 100];
      const [rMin, rMax] = this.opts.rightRange || [0, 100];

      const yLeft = (v) => padT + plotH - ((v - lMin) / (lMax - lMin || 1)) * plotH;
      const yRight = (v) => padT + plotH - ((v - rMin) / (rMax - rMin || 1)) * plotH;

      // Grid lines + Y labels
      ctx.strokeStyle = gridCol;
      ctx.lineWidth = 1;
      ctx.font = '11px ' + (cssVar('--font-mono') || 'monospace');
      ctx.fillStyle = textCol;

      const steps = 4;
      for (let i = 0; i <= steps; i++) {
        const y = padT + (plotH * i) / steps;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();

        const lv = lMax - ((lMax - lMin) * i) / steps;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(Math.round(lv * 10) / 10, padL - 6, y);

        if (this.opts.rightRange) {
          const rv = rMax - ((rMax - rMin) * i) / steps;
          ctx.textAlign = 'left';
          ctx.fillText(Math.round(rv * 10) / 10, w - padR + 6, y);
        }
      }

      // Threshold lines
      for (const th of this.opts.thresholds) {
        const y = th.axis === 'right' ? yRight(th.value) : yLeft(th.value);
        if (y >= padT && y <= padT + plotH) {
          ctx.save();
          ctx.strokeStyle = th.color || '#f43f5e';
          ctx.setLineDash([5, 4]);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(padL, y);
          ctx.lineTo(w - padR, y);
          ctx.stroke();
          ctx.fillStyle = th.color || '#f43f5e';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          ctx.fillText(th.label || '', w - padR - 4, y - 3);
          ctx.restore();
        }
      }

      if (this.data.length < 2) {
        ctx.fillStyle = textCol;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Запустите симуляцию для отображения трендов…', padL + plotW / 2, padT + plotH / 2);
        return;
      }

      const n = this.data.length;
      const xOf = (i) => padL + (i / (n - 1)) * plotW;

      // X-axis tick labels
      ctx.fillStyle = textCol;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const xMarks = 5;
      for (let i = 0; i <= xMarks; i++) {
        const idx = Math.round(((n - 1) * i) / xMarks);
        const pt = this.data[idx];
        const lbl = pt && pt.tick !== undefined ? 't=' + pt.tick : String(idx);
        ctx.fillText(lbl, xOf(idx), padT + plotH + 7);
      }

      // Draw each series
      for (const s of this.opts.series) {
        const yFn = s.axis === 'right' ? yRight : yLeft;
        ctx.save();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.width || 2;
        if (s.dashed) ctx.setLineDash([6, 4]);

        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const val = this.data[i][s.key];
          if (val === undefined || val === null || Number.isNaN(val)) continue;
          const x = xOf(i);
          const y = Math.max(padT, Math.min(padT + plotH, yFn(val)));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        if (s.fill) {
          ctx.setLineDash([]);
          ctx.lineTo(xOf(n - 1), padT + plotH);
          ctx.lineTo(xOf(0), padT + plotH);
          ctx.closePath();
          ctx.fillStyle = s.fill;
          ctx.fill();
        }
        ctx.restore();
      }

      // Hover crosshair & tooltip
      if (this.hoverIdx >= 0 && this.hoverIdx < n) {
        const pt = this.data[this.hoverIdx];
        const hx = xOf(this.hoverIdx);

        ctx.save();
        ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.35)' : 'rgba(226, 232, 240, 0.35)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, padT + plotH);
        ctx.stroke();
        ctx.restore();

        // Dots
        for (const s of this.opts.series) {
          const val = pt[s.key];
          if (val === undefined || val === null) continue;
          const yFn = s.axis === 'right' ? yRight : yLeft;
          const hy = Math.max(padT, Math.min(padT + plotH, yFn(val)));
          ctx.beginPath();
          ctx.fillStyle = s.color;
          ctx.arc(hx, hy, 4, 0, Math.PI * 2);
          ctx.fill();
        }

        // Tooltip box
        const lines = ['Такт: ' + (pt.tick ?? this.hoverIdx)];
        for (const s of this.opts.series) {
          const val = pt[s.key];
          if (val === undefined || val === null) continue;
          lines.push(`${s.label}: ${Number(val).toFixed(1)}${s.unit ? ' ' + s.unit : ''}`);
        }
        ctx.font = '11px ' + (cssVar('--font-mono') || 'monospace');
        const boxW = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 18;
        const boxH = lines.length * 16 + 10;
        const bx = hx + 12 + boxW > w - padR ? hx - boxW - 12 : hx + 12;
        const by = padT + 6;

        ctx.fillStyle = isLight ? 'rgba(255,255,255,0.95)' : 'rgba(15, 23, 42, 0.94)';
        ctx.strokeStyle = cssVar('--border-strong') || '#31496b';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, boxW, boxH, 6);
        ctx.fill();
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        lines.forEach((line, idx) => {
          ctx.fillStyle = idx === 0 ? textCol : (this.opts.series[idx - 1]?.color || cssVar('--text'));
          ctx.fillText(line, bx + 9, by + 6 + idx * 16);
        });
      }
    }
  }

  /* ---------- Event & Alarm Logger ---------- */
  class EventLog {
    constructor(containerEl, maxEntries) {
      this.el = containerEl;
      this.max = maxEntries || 40;
      this.entries = [];
    }
    add(tick, level, msg) {
      const item = { tick, level, msg };
      this.entries.unshift(item);
      if (this.entries.length > this.max) this.entries.pop();
      this.render();
    }
    clear() {
      this.entries = [];
      this.render();
    }
    render() {
      if (!this.el) return;
      if (!this.entries.length) {
        this.el.innerHTML = '<div class="log-entry"><span class="log-tick">t=0</span><span class="log-lvl INFO">INFO</span><span class="log-msg">Система готова к запуску эксперимента.</span></div>';
        return;
      }
      this.el.innerHTML = this.entries.map((e) =>
        `<div class="log-entry"><span class="log-tick">t=${e.tick}</span><span class="log-lvl ${e.level}">${e.level}</span><span class="log-msg">${escapeHtml(e.msg)}</span></div>`
      ).join('');
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /* ---------- A/B Experiment Comparison Helper ---------- */
  /**
   * Renders baseline vs current KPIs into a tbody element.
   * specs: [{ key, label, unit, higherIsBetter, digits }]
   */
  function renderABTable(tbodyEl, specs, current, baseline) {
    if (!tbodyEl) return;
    tbodyEl.innerHTML = specs.map((s) => {
      const curVal = current[s.key];
      const baseVal = baseline ? baseline.metrics[s.key] : null;
      const digits = s.digits ?? 1;
      const fmt = (v) => (v === null || v === undefined || Number.isNaN(v)) ? '—' : Number(v).toFixed(digits) + (s.unit ? ' ' + s.unit : '');
      let deltaHtml = '<span class="delta-neu">—</span>';
      if (baseVal !== null && baseVal !== undefined && !Number.isNaN(baseVal) && !Number.isNaN(curVal)) {
        const diff = curVal - baseVal;
        if (Math.abs(diff) < Math.pow(10, -digits) * 0.5) {
          deltaHtml = '<span class="delta-neu">0</span>';
        } else {
          const isGood = s.higherIsBetter ? diff > 0 : diff < 0;
          const sign = diff > 0 ? '+' : '';
          deltaHtml = `<span class="${isGood ? 'delta-good' : 'delta-bad'}">${sign}${diff.toFixed(digits)}</span>`;
        }
      }
      return `<tr>
        <td>${s.label}</td>
        <td class="num">${fmt(curVal)}</td>
        <td class="num">${baseline ? fmt(baseVal) : '—'}</td>
        <td class="num">${deltaHtml}</td>
      </tr>`;
    }).join('');
  }

  /* ---------- CSV Export ---------- */
  function exportCSV(filename, rows) {
    if (!rows || !rows.length) return;
    const cols = Object.keys(rows[0]);
    const lines = [cols.join(',')];
    for (const r of rows) {
      lines.push(cols.map((c) => {
        const v = r[c];
        return typeof v === 'number' ? Number(v.toFixed(3)) : JSON.stringify(v ?? '');
      }).join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  /* ---------- Interactive 5-Block Loop Strip Highlighting ---------- */
  function initLoopStrip() {
    const nodes = document.querySelectorAll('.loop-node[data-target]');
    nodes.forEach((node) => {
      node.addEventListener('click', () => {
        const targetId = node.getAttribute('data-target');
        const panel = document.getElementById(targetId);
        document.querySelectorAll('.loop-node').forEach((n) => n.classList.remove('focused'));
        document.querySelectorAll('.panel').forEach((p) => p.classList.remove('highlight'));
        node.classList.add('focused');
        if (panel) {
          panel.classList.add('highlight');
          panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          setTimeout(() => panel.classList.remove('highlight'), 1800);
        }
      });
    });
  }

  /* ---------- Clamp Helper ---------- */
  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  global.SCADA = {
    initTheme,
    getTheme,
    applyTheme,
    createPRNG,
    MovingAverage,
    prepareCanvas,
    cssVar,
    ScadaChart,
    EventLog,
    renderABTable,
    exportCSV,
    initLoopStrip,
    clamp
  };
})(window);
