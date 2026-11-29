import { DrawingTools } from './drawing-tools.js';
import { numberValue } from './chart-engine.js';

const positive = '#23887b';
const negative = '#bd515d';

export class ChartCanvas {
  constructor(canvas, { dataset, compact = false, onInspect = () => {}, onError = () => {}, onWindow = () => {}, drawingOptions = {} }) {
    this.canvas = canvas;
    this.dataset = dataset;
    this.compact = compact;
    this.onInspect = onInspect;
    this.onError = onError;
    this.onWindow = onWindow;
    this.tools = new DrawingTools(this, drawingOptions);
    this.abort = new AbortController();
    this.pointers = new Map();
    this.observer = new ResizeObserver(() => this.schedule());
    this.observer.observe(canvas);
    this.start = 0; this.end = 0; this.hover = null;
    if (!compact) this.listen();
  }

  destroy() {
    this.abort.abort();
    this.observer.disconnect();
    cancelAnimationFrame(this.frame);
  }

  setData(model, start = 0, end = model.bars.length) {
    this.tools.cancel();
    this.model = model;
    this.hover = null;
    this.setWindow(start, end);
  }

  setWindow(start, end) {
    const total = this.model?.bars.length || 0;
    const count = Math.max(Math.min(1, total), Math.min(total, Math.round(end - start)));
    this.start = Math.max(0, Math.min(Math.round(start), total - count));
    this.end = this.start + count;
    this.onWindow(this.start, this.end);
    this.schedule();
  }

  zoom(factor, anchor = .5) {
    const count = this.end - this.start;
    const next = Math.max(5, Math.round(count * factor));
    const center = this.start + count * anchor;
    this.setWindow(center - next * anchor, center + next * (1 - anchor));
  }

  pan(direction) {
    const shift = Math.max(1, Math.round((this.end - this.start) * .2)) * direction;
    this.setWindow(this.start + shift, this.end + shift);
  }

  latest() {
    const count = this.end - this.start;
    this.setWindow(this.model.bars.length - count, this.model.bars.length);
  }

  schedule() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  listen() {
    const canvas = this.canvas;
    const options = { signal: this.abort.signal };
    canvas.addEventListener('wheel', event => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      this.zoom(event.deltaY > 0 ? 1.2 : .8, Math.max(0, Math.min(1, event.offsetX / canvas.clientWidth)));
    }, { ...options, passive: false });
    canvas.addEventListener('keydown', event => {
      if (event.key === 'Escape' && (this.tools.pending.length || this.tools.edit)) { event.preventDefault(); event.stopPropagation(); this.tools.cancel(); return; }
      const actions = { ArrowLeft: () => this.pan(-1), ArrowRight: () => this.pan(1), '+': () => this.zoom(.75), '=': () => this.zoom(.75), '-': () => this.zoom(1.3), End: () => this.latest() };
      if (actions[event.key]) { event.preventDefault(); actions[event.key](); }
    }, options);
    canvas.addEventListener('pointerdown', event => {
      if (!this.model) return;
      if (this.tools.down(event)) return;
      canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, event.clientX);
      this.drag = { x: event.clientX, start: this.start, end: this.end };
      if (this.pointers.size === 2) {
        const positions = [...this.pointers.values()];
        this.pinch = { distance: Math.abs(positions[0] - positions[1]), start: this.start, end: this.end };
      }
    }, options);
    canvas.addEventListener('pointermove', event => {
      if (!this.model) return;
      if (this.tools.move(event)) return;
      if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, event.clientX);
      if (this.pointers.size >= 2 && this.pinch?.distance > 0) {
        const positions = [...this.pointers.values()];
        const distance = Math.abs(positions[0] - positions[1]);
        const count = (this.pinch.end - this.pinch.start) * this.pinch.distance / Math.max(1, distance);
        const center = (this.pinch.start + this.pinch.end) / 2;
        this.setWindow(center - count / 2, center + count / 2);
      } else if (this.pointers.size === 1 && this.drag) {
        const shift = (this.drag.x - event.clientX) / Math.max(1, canvas.clientWidth - 80) * (this.drag.end - this.drag.start);
        this.setWindow(this.drag.start + shift, this.drag.end + shift);
      }
      const x = event.clientX - canvas.getBoundingClientRect().left;
      const index = Math.floor((x - 12) / Math.max(1, canvas.clientWidth - 88) * (this.end - this.start)) + this.start;
      this.hover = Math.min(this.end - 1, Math.max(this.start, index));
      if (this.hover >= 0) this.onInspect(this.hover);
      this.schedule();
    }, options);
    const release = event => {
      this.tools.up(event, event.type === 'pointercancel');
      this.pointers.delete(event.pointerId);
      this.pinch = null;
      this.drag = this.pointers.size ? { x: [...this.pointers.values()][0], start: this.start, end: this.end } : null;
    };
    canvas.addEventListener('pointerup', release, options);
    canvas.addEventListener('pointercancel', release, options);
    canvas.addEventListener('pointerleave', () => {
      if (this.pointers.size) return;
      this.hover = null; this.onInspect(this.end - 1); this.schedule();
    }, options);
  }

  draw() {
    if (!this.model) return;
    const canvas = this.canvas;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio; canvas.height = height * ratio;
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
    this.projection = null;
    this.onError('');
    try { this.paint(ctx, width, height); }
    catch (error) {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#a73340'; ctx.font = '14px sans-serif';
      ctx.fillText('표시 설정을 확인해 주세요.', 16, height / 2);
      this.projection = null;
      this.onError(error.message);
    }
  }

  paint(ctx, width, height) {
    const { bars, settings, indicators } = this.model;
    const visible = bars.slice(this.start, this.end);
    const studies = indicators.filter(indicator => indicator.visible);
    const separate = studies.some(indicator => indicator.panel === 'separate');
    const top = this.compact ? 12 : 42;
    const bottom = height - (this.compact ? 24 : 42);
    const split = separate ? top + (bottom - top) * .66 : bottom;
    const left = 12, right = Math.max(30, width - 76);
    const step = (right - left) / Math.max(1, visible.length);
    const x = index => left + (index - this.start + .5) * step;
    const field = this.dataset.kind === 'ohlcv' ? 'close' : 'value';
    if (!this.compact) {
      ctx.fillStyle = '#17233b'; ctx.font = 'bold 14px sans-serif';
      ctx.fillText(`${this.dataset.name} · ${this.dataset.unit}`, left, 21, width - 24);
    }
    if (!visible.length) { ctx.fillStyle = '#6b778c'; ctx.font = '14px sans-serif'; ctx.fillText('표시할 자료가 없습니다.', left, top + 35); return; }
    const transform = value => {
      if (settings.scale === 'log') {
        if (value <= 0) throw new Error('로그 축에는 0 이하의 값이나 지표를 표시할 수 없습니다. 선형 축을 선택해 주세요.');
        return Math.log(value);
      }
      return value;
    };
    const drawPanel = (panel, yTop, yBottom) => {
      const panelStudies = studies.filter(indicator => indicator.panel === panel);
      const values = [];
      if (panel === 'overlay') for (const bar of visible) {
        const fields = ['candles','bars'].includes(settings.type) ? ['low','high'] : [field];
        for (const key of fields) { const value = numberValue(bar, key); if (value !== null) values.push(transform(value)); }
      }
      for (const indicator of panelStudies) for (const line of Object.values(indicator.lines)) {
        for (let index = this.start; index < this.end; index++) if (line[index] !== null) values.push(transform(line[index]));
      }
      if (!values.length) return;
      let low = Infinity, high = -Infinity;
      for (const value of values) { low = Math.min(low, value); high = Math.max(high, value); }
      if (panel === 'overlay' && settings.type === 'columns' && settings.scale === 'linear') { low = Math.min(low, 0); high = Math.max(high, 0); }
      const padding = (high - low) * .1 || Math.max(Math.abs(low) * .02, .01);
      low -= padding; high += padding;
      const y = value => yBottom - (transform(value) - low) / (high - low) * (yBottom - yTop);
      if (panel === 'overlay') this.projection = { left,right,top:yTop,bottom:yBottom,x,y, index: px => this.start + (px-left)/step - .5, value: py => { const v = low+(yBottom-py)/(yBottom-yTop)*(high-low); return settings.scale === 'log' ? Math.exp(v) : v; } };
      ctx.font = '11px sans-serif';
      for (let tick = 0; tick < 4; tick++) {
        const position = yTop + tick / 3 * (yBottom - yTop);
        ctx.strokeStyle = '#e9edf3'; ctx.lineWidth = 1; ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(left, position); ctx.lineTo(right, position); ctx.stroke();
        const value = high - tick / 3 * (high - low);
        ctx.fillStyle = '#78859b';
        ctx.fillText((settings.scale === 'log' ? Math.exp(value) : value).toLocaleString('en-US', { maximumFractionDigits: 4 }), right + 7, position + 4, 66);
      }
      const drawLine = (line, color, dashed = false) => {
        ctx.strokeStyle = color; ctx.lineWidth = this.compact ? 1.5 : 1.8; ctx.setLineDash(dashed ? [4, 3] : []);
        ctx.beginPath();
        let connected = false;
        for (let index = this.start; index < this.end; index++) {
          if (line[index] === null) { connected = false; continue; }
          if (connected) ctx.lineTo(x(index), y(line[index])); else ctx.moveTo(x(index), y(line[index]));
          connected = true;
        }
        ctx.stroke(); ctx.setLineDash([]);
      };
      if (panel === 'overlay') {
        if (settings.type === 'line') drawLine(bars.map(bar => numberValue(bar, field)), positive);
        for (let index = this.start; index < this.end; index++) {
          const bar = bars[index];
          const value = numberValue(bar, field);
          if (value === null) continue;
          const center = x(index), barWidth = Math.max(1, Math.min(18, step * .65));
          ctx.fillStyle = positive; ctx.strokeStyle = positive; ctx.lineWidth = 1;
          if (settings.type === 'points' || (settings.type === 'line' && visible.length === 1)) { ctx.beginPath(); ctx.arc(center, y(value), 3, 0, Math.PI * 2); ctx.fill(); }
          if (settings.type === 'columns') {
            const baseline = settings.scale === 'linear' ? y(0) : yBottom;
            ctx.fillRect(center - barWidth / 2, Math.min(y(value), baseline), barWidth, Math.max(1, Math.abs(baseline - y(value))));
          }
          if (['candles','bars'].includes(settings.type)) {
            const open = numberValue(bar, 'open'), close = numberValue(bar, 'close');
            ctx.fillStyle = ctx.strokeStyle = close >= open ? positive : negative;
            ctx.beginPath(); ctx.moveTo(center, y(numberValue(bar, 'high'))); ctx.lineTo(center, y(numberValue(bar, 'low'))); ctx.stroke();
            if (settings.type === 'candles') ctx.fillRect(center - barWidth / 2, Math.min(y(open), y(close)), barWidth, Math.max(1, Math.abs(y(open) - y(close))));
            else { ctx.beginPath(); ctx.moveTo(center - barWidth / 2, y(open)); ctx.lineTo(center, y(open)); ctx.moveTo(center, y(close)); ctx.lineTo(center + barWidth / 2, y(close)); ctx.stroke(); }
          }
        }
      }
      for (const indicator of panelStudies) for (const [name, line] of Object.entries(indicator.lines)) drawLine(line, indicator.color, ['upper','lower'].includes(name));
    };
    drawPanel('overlay', top, separate ? split - 22 : bottom);
    if (separate) drawPanel('separate', split + 12, bottom);
    this.tools.paint(ctx);
    ctx.font = '11px sans-serif'; ctx.fillStyle = '#78859b';
    ctx.fillText(visible[0].period, left, bottom + 18);
    ctx.textAlign = 'right'; ctx.fillText(visible.at(-1).endPeriod, right, bottom + 18); ctx.textAlign = 'left';
    if (!this.compact) {
      ctx.fillText(`출처 ${this.dataset.sourceId} · ${settings.interval} · ${settings.scale}`, left, height - 5, width - 24);
      if (this.hover >= this.start && this.hover < this.end && this.hover !== null) {
        ctx.strokeStyle = '#909bb1'; ctx.setLineDash([3, 3]); ctx.beginPath();
        ctx.moveTo(x(this.hover), top); ctx.lineTo(x(this.hover), bottom); ctx.stroke(); ctx.setLineDash([]);
      }
    }
  }

  exportPng() {
    this.draw();
    const link = document.createElement('a');
    link.download = `chartbook-${this.dataset.id}.png`;
    link.href = this.canvas.toDataURL('image/png');
    link.click();
  }
}
