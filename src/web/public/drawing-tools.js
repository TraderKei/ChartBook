import { barKey, axisValue, fromAxis, drawingStatus, resolvePoints, translateDrawing, segments, validateDrawings } from './drawings.js';

export class DrawingTools {
  constructor(renderer, { change = () => {}, select = () => {}, hint = () => {} } = {}) {
    this.r = renderer; this.change = change; this.select = select; this.hint = hint;
    this.mode = 'pan'; this.pending = []; this.selected = null;
    this.style = { color:'#a34c9c', width:2, extend:'none' };
  }
  get drawings() { return this.r.model?.settings.drawings || []; }
  setMode(mode) { this.mode = mode; this.cancel(); this.hint(mode === 'line' ? '서로 다른 봉에서 두 점을 차례로 선택하세요.' : mode === 'channel' ? '기준선 두 점과 채널 폭을 정할 세 번째 점을 선택하세요.' : mode === 'select' ? '선을 선택한 뒤 몸체 또는 끝점을 드래그하세요.' : '차트를 드래그하여 이동합니다.'); }
  cancel() { this.pending = []; this.edit = null; this.r.schedule(); }
  choose(id) { this.selected = id; this.select(id); this.r.schedule(); }
  coordinates(event) {
    const p = this.r.projection; if (!p) return null;
    const rect = this.r.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    if (x < p.left || x > p.right || y < p.top || y > p.bottom) return null;
    const index = Math.max(this.r.start,Math.min(this.r.end-1,Math.round(p.index(x))));
    const bar = this.r.model.bars[index];
    if (!bar || bar.status !== 'observed') return null;
    return { x,y,index,value:p.value(y), key:barKey(bar,this.r.model.settings.interval) };
  }
  down(event) {
    if (this.mode === 'pan') return false;
    if (this.edit) return true;
    const point = this.coordinates(event); if (!point) return true;
    if (['line','channel'].includes(this.mode)) {
      if (this.pending.length === 1 && this.pending[0].key === point.key) { this.hint('두 번째 점은 다른 봉을 선택해 주세요.'); return true; }
      this.pending.push({ key:point.key,value:point.value });
      if (this.pending.length === (this.mode === 'line' ? 2 : 3)) {
        const { settings } = this.r.model;
        const d = { id:crypto.randomUUID(),version:1,kind:this.mode,axis:'price',interval:settings.interval,scale:settings.scale,
          transform:this.r.dataset.transformVersion,adjustment:this.r.dataset.adjustment,...this.style,points:this.pending };
        try { validateDrawings([d]); this.change([...this.drawings,d]); this.choose(d.id); this.pending=[]; this.hint('그리기를 추가했습니다. 설정 저장으로 보존하세요.'); }
        catch(error) { this.pending=[]; this.hint(error.message); }
      }
      this.r.schedule(); return true;
    }
    const p = this.r.projection;
    for (const d of [...this.drawings].reverse()) {
      if (drawingStatus(d,this.r.model,this.r.dataset)) continue;
      const points = resolvePoints(d,this.r.model.bars);
      const handle = points.findIndex(q => Math.hypot(p.x(q.index)-point.x,p.y(fromAxis(q.value,d.scale))-point.y) <= 12);
      const hit = handle >= 0 || segments(d,this.r.model.bars,this.r.start,this.r.end-1).some(([a,b]) => {
        const ax=p.x(a.index),ay=p.y(fromAxis(a.value,d.scale)),bx=p.x(b.index),by=p.y(fromAxis(b.value,d.scale));
        const t=Math.max(0,Math.min(1,((point.x-ax)*(bx-ax)+(point.y-ay)*(by-ay))/((bx-ax)**2+(by-ay)**2)));
        return Math.hypot(point.x-ax-t*(bx-ax),point.y-ay-t*(by-ay))<=10;
      });
      if (hit) { this.choose(d.id); this.edit={ original:structuredClone(d), draft:d, point, handle, pointer:event.pointerId }; this.r.canvas.setPointerCapture(event.pointerId); return true; }
    }
    this.choose(null); return true;
  }
  move(event) {
    if (this.mode === 'pan') return false;
    if (!this.edit || event.pointerId !== this.edit.pointer) return true;
    const point=this.coordinates(event); if (!point) return true;
    const { original,handle }=this.edit;
    let draft;
    if (handle>=0) {
      draft=structuredClone(original); draft.points[handle]={key:point.key,value:point.value};
      try { validateDrawings([draft]); } catch { return true; }
    } else draft=translateDrawing(original,this.r.model.bars,point.index-this.edit.point.index,
      axisValue(point.value,original.scale)-axisValue(this.edit.point.value,original.scale));
    if (draft) { this.edit.draft=draft; this.r.schedule(); }
    return true;
  }
  up(event, cancelled=false) {
    if (!this.edit || event.pointerId !== this.edit.pointer) return;
    const { original,draft }=this.edit; this.edit=null;
    if (!cancelled && JSON.stringify(original)!==JSON.stringify(draft)) this.change(this.drawings.map(d=>d.id===original.id?draft:d));
    this.r.schedule();
  }
  paint(ctx) {
    const p=this.r.projection; if (!p) return;
    ctx.save(); ctx.beginPath(); ctx.rect(p.left,p.top,p.right-p.left,p.bottom-p.top); ctx.clip();
    for (const saved of this.drawings) {
      const d=this.edit?.original.id===saved.id?this.edit.draft:saved;
      if (drawingStatus(d,this.r.model,this.r.dataset)) continue;
      ctx.strokeStyle=d.color; ctx.fillStyle=d.color; ctx.lineWidth=d.width; ctx.setLineDash([]);
      for (const [a,b] of segments(d,this.r.model.bars,this.r.start,this.r.end-1)) {
        ctx.beginPath();ctx.moveTo(p.x(a.index),p.y(fromAxis(a.value,d.scale)));ctx.lineTo(p.x(b.index),p.y(fromAxis(b.value,d.scale)));ctx.stroke();
      }
      if (d.id===this.selected && !this.r.compact) for (const q of resolvePoints(d,this.r.model.bars)) {
        ctx.beginPath();ctx.arc(p.x(q.index),p.y(fromAxis(q.value,d.scale)),5,0,Math.PI*2);ctx.fill();
      }
    }
    ctx.fillStyle=this.style.color;
    for (const q of this.pending) {
      const index=this.r.model.bars.findIndex(b=>barKey(b,this.r.model.settings.interval)===q.key);
      ctx.beginPath();ctx.arc(p.x(index),p.y(q.value),5,0,Math.PI*2);ctx.fill();
    }
    ctx.restore();
  }
}
