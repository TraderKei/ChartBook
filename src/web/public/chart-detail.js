import { mountObservationTable } from './observation-table.js';
import { drawingStatus } from './drawings.js';
import { defaultSettings, validateSettings, prepareChart, intervals, indicatorLabel, rangeStart, COLORS, POLICY } from './chart-engine.js';
import { ChartCanvas } from './chart-view.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const periods = { native: '원본 주기', daily: '일봉', weekly: '주봉', monthly: '월봉' };
const kinds = { sma: '이동평균 SMA', ema: '이동평균 EMA', bollinger: '볼린저밴드', channel: 'Price Channel' };
const fields = { value: '값', open: '시가', high: '고가', low: '저가', close: '종가' };
const typeNames = { line: '선', candles: '캔들', bars: 'OHLC 바', points: '점', columns: '막대' };

export function mountDetail(container, { dataset, observations, item, onSave }) {
  let settings = validateSettings(dataset, item.chart || defaultSettings());
  let range = item.range;
  let model;
  let dirty = false;
  const drawingHistory = [];
  const abort = new AbortController();
  const types = dataset.kind === 'ohlcv' ? ['line','candles','bars'] : ['line','points','columns'];
  const inputFields = dataset.kind === 'ohlcv' ? ['close','open','high','low'] : ['value'];
  const options = (entries, selected) => entries.map(([value, label]) => `<option value="${value}" ${selected === value ? 'selected' : ''}>${escape(label)}</option>`).join('');
  container.innerHTML = `
    <div class="detail-controls">
      <label>봉 주기<select id="detail-interval">${options(intervals(dataset).map(key => [key,periods[key]]),settings.interval)}</select></label>
      <label>차트형<select id="detail-type">${options(types.map(key => [key,typeNames[key]]),settings.type)}</select></label>
      <label>가격 축<select id="detail-scale">${options([['linear','선형'],['log','로그']],settings.scale)}</select></label>
      <label>표시 기간<select id="detail-range">${options([['1m','최근 30일'],['3m','최근 90일'],['1y','최근 365일'],['all','전체 이력']],range)}</select></label>
      <button class="primary" id="detail-save" type="button">설정 저장</button>
    </div>
    <p class="detail-message" role="status">카드별 지표와 표시 설정을 저장할 수 있습니다.</p>
    <div class="chart-navigation" aria-label="차트 탐색">
      <button type="button" data-chart-command="older">이전 구간</button>
      <button type="button" data-chart-command="newer">다음 구간</button>
      <button type="button" data-chart-command="zoom-in" aria-label="차트 확대">＋</button>
      <button type="button" data-chart-command="zoom-out" aria-label="차트 축소">−</button>
      <button type="button" data-chart-command="latest">최근 값</button>
      <button type="button" data-chart-command="reset">기간 초기화</button>
      <button type="button" data-chart-command="export">PNG 저장</button>
    </div>
    <div class="drawing-toolbar">
      <label>그리기 도구<select id="drawing-mode"><option value="pan">차트 이동</option><option value="line">직선</option><option value="channel">평행 채널</option><option value="select">선 선택·이동</option></select></label>
      <label>선 색상<input id="drawing-color" type="color" value="#a34c9c"></label>
      <label>선 굵기<select id="drawing-width"><option>1</option><option selected>2</option><option>3</option><option>4</option><option>5</option><option>6</option></select></label>
      <label>연장<select id="drawing-extend"><option value="none">없음</option><option value="left">왼쪽</option><option value="right">오른쪽</option><option value="both">양쪽</option></select></label>
      <button type="button" id="drawing-undo" disabled>그리기 되돌리기</button>
      <button type="button" id="drawing-cancel">작성 취소</button>
    </div>
    <p class="drawing-hint" role="status">직선은 두 점, 평행 채널은 세 점을 선택합니다. 주 가격 축에 그립니다.</p>
    <div class="drawing-list"></div>
    <div class="chart-readout" aria-live="off"></div>
    <div class="analysis-canvas-wrap"><canvas tabindex="0" role="img" aria-label="${escape(dataset.name)} 상세 차트. 방향키로 이동, 더하기와 빼기로 확대 축소"></canvas></div>
    <p class="chart-error" role="alert"></p>
    <div class="analysis-caption"><span class="window-label"></span><span>드래그 이동 · Ctrl+휠 확대 · 터치 이동/핀치</span></div>
    <details class="indicator-settings" open><summary>보조지표 설정</summary>
      <div class="indicator-add"><label>지표 종류<select id="indicator-kind">${Object.entries(kinds).map(([key,label]) => `<option value="${key}" ${key === 'channel' && dataset.kind !== 'ohlcv' ? 'disabled' : ''}>${label}</option>`).join('')}</select></label><button class="secondary" type="button" id="indicator-add">지표 추가</button></div>
      <p class="hint">${dataset.kind !== 'ohlcv' ? 'Price Channel에는 고가·저가가 있는 OHLCV 데이터가 필요합니다. ' : ''}기간은 선택한 봉의 개수입니다. EMA는 초기 SMA로 시작하며, 결측 시 지표를 다시 계산합니다.</p>
      <div class="indicator-list"></div>
    </details>
    <details class="analysis-source"><summary>원자료와 계산 기준</summary>
      <p class="hint">출처 ${escape(dataset.sourceId)} · 단위 ${escape(dataset.unit)} · 원본 시간대 ${escape(dataset.timeZone)} · ${escape(dataset.adjustment)} · 정책 ${POLICY}</p>
      <p class="hint">주봉은 거래일 기준 월요일부터, 월봉은 매월 1일부터 묶습니다. 단일 수치는 구간의 마지막 관측값, OHLCV는 시가·최고가·최저가·종가·거래량 합계입니다. 결측을 포함한 묶음은 미산출합니다. 현재 진행 중인 구간에는 추가 관측이 반영될 수 있습니다.</p>
      <p class="hint">볼린저밴드는 SMA ± 배수 × 모집단 표준편차입니다. 원본·집계 값은 소수 문자열로 보존하고, 지표와 화면 좌표는 배정밀도 부동소수점으로 계산합니다.</p>
      <div class="data-table"></div>
      <p class="source-reference"></p>
    </details>`;
  const find = selector => container.querySelector(selector);
  const message = (text, error = false) => {
    find('.detail-message').textContent = text;
    find('.detail-message').classList.toggle('error', error);
  };
  const inspect = index => {
    const bar = model?.bars[index];
    if (!bar) { find('.chart-readout').textContent = '표시할 자료가 없습니다.'; return; }
    const values = bar.values ? Object.entries(bar.values).map(([key,value]) => `${fields[key] || (key === 'volume' ? '거래량' : key)} ${value ?? '미제공'}`).join('  ·  ') : '결측 / 미발표';
    const studies = model.indicators.filter(indicator => indicator.visible).map(indicator => `${indicatorLabel(indicator)} ${Object.entries(indicator.lines).map(([key,line]) => `${key} ${line[index] === null ? '—' : line[index].toLocaleString('en-US',{maximumFractionDigits:6})}`).join(' / ')}`).join('  ·  ');
    find('.chart-readout').textContent = `${bar.period}  |  ${values}${studies ? `  |  ${studies}` : ''}`;
    const first = bar.sources[0];
    find('.source-reference').textContent = first ? `선택 관측 근거 ${bar.sources.length}건 · 원본 ${first.rawReference} · 버전 ${first.revision} · 발표 ${first.publishedAt || '미확인'} · 수신 ${first.receivedAt}` : '';
  };
  const renderer = new ChartCanvas(find('canvas'), {
    dataset, onInspect: inspect,
    drawingOptions: {
      change: drawings => updateDrawings(drawings),
      select: id => {
        const d = settings.drawings?.find(d=>d.id===id);
        if (d) { find('#drawing-color').value=d.color; find('#drawing-width').value=String(d.width); find('#drawing-extend').value=d.extend; renderer.tools.style={color:d.color,width:d.width,extend:d.extend}; }
        renderDrawings();
      },
      hint: text => { find('.drawing-hint').textContent=text; },
    },
    onError: text => { find('.chart-error').textContent = text; },
    onWindow: (start,end) => { find('.window-label').textContent = `${end - start}개 봉 표시 / 전체 ${model?.bars.length || 0}개`; },
  });

  function refreshChart(reset = true) {
    model = prepareChart(dataset, observations, settings);
    find('.analysis-canvas-wrap').classList.toggle('with-panel', settings.indicators.some(indicator => indicator.visible && indicator.panel === 'separate'));
    const start = reset ? rangeStart(model.bars, range) : renderer.start;
    const end = reset ? model.bars.length : renderer.end;
    renderer.setData(model, start, end);
    inspect(end - 1);
    renderDrawings();
    find('.data-table').innerHTML = `<table><thead><tr><th>구간</th><th>값 / 종가</th><th>상태</th><th>원본 수</th></tr></thead><tbody>${model.bars.slice(-30).reverse().map(bar => `<tr><td>${escape(bar.startPeriod)} ~ ${escape(bar.endPeriod)}</td><td>${escape(bar.values?.value ?? bar.values?.close ?? '—')}</td><td>${bar.status === 'observed' ? '관측' : bar.status === 'closed' ? '휴장' : '결측'}</td><td>${bar.sources.length}</td></tr>`).join('')}</tbody></table>`;
  }

  function renderDrawings() {
    find('#drawing-undo').disabled = !drawingHistory.length;
    find('.drawing-list').innerHTML = (settings.drawings || []).map((d,i) => {
      const status = model ? drawingStatus(d,model,dataset) : '';
      return '<div class="drawing-row"><button type="button" data-select-drawing="'+d.id+'" aria-pressed="'+(renderer.tools.selected===d.id)+'">'+(i+1)+'. '+(d.kind==='line'?'직선':'평행 채널')+'</button><span>'+escape(status || '표시 중')+'</span><button type="button" data-delete-drawing="'+d.id+'">삭제</button></div>';
    }).join('');
  }
  function updateDrawings(drawings, remember = true) {
    const next = validateSettings(dataset,{...settings,drawings});
    if (remember) { drawingHistory.push(structuredClone(settings.drawings || [])); if (drawingHistory.length > 50) drawingHistory.shift(); }
    settings=next; refreshChart(false); markDirty();
  }

  function markDirty() { dirty = true; message('변경 사항을 카드에 저장해 주세요.'); }

  function renderIndicators() {
    find('.indicator-list').innerHTML = settings.indicators.map(indicator => `
      <div class="indicator-row" data-indicator-id="${indicator.id}">
        <div class="indicator-title"><strong>${escape(indicatorLabel(indicator))}</strong><label class="checkbox-label"><input type="checkbox" name="visible" ${indicator.visible ? 'checked' : ''}>표시</label><button type="button" data-remove-indicator="${indicator.id}" aria-label="${escape(indicatorLabel(indicator))} 삭제">삭제</button></div>
        <div class="indicator-fields">
          <label>기간<input type="number" name="period" min="1" max="1000" value="${indicator.period}"></label>
          <label>입력<select name="field" ${indicator.kind === 'channel' ? 'disabled' : ''}>${indicator.kind === 'channel' ? '<option>고가·저가</option>' : options(inputFields.map(key=>[key,fields[key]]),indicator.field)}</select></label>
          <label>표시 위치<select name="panel">${options([['overlay','주 차트'],['separate','별도 패널']],indicator.panel)}</select></label>
          <label>색상<input name="color" type="color" value="${indicator.color}"></label>
          ${indicator.kind === 'bollinger' ? `<label>표준편차 배수<input type="number" name="deviations" step="0.1" min="0.1" max="10" value="${indicator.deviations}"></label>` : ''}
          ${indicator.kind === 'channel' ? `<label class="checkbox-label"><input name="includeCurrent" type="checkbox" ${indicator.includeCurrent ? 'checked' : ''}>현재 봉 포함</label>` : ''}
        </div>
      </div>`).join('') || '<p class="hint">추가한 지표가 없습니다.</p>';
    find('#indicator-add').disabled = settings.indicators.length >= 12;
  }

  container.addEventListener('change', event => {
    try {
      if (event.target.id === 'drawing-mode') { renderer.tools.setMode(event.target.value); return; }
      if (['drawing-color','drawing-width','drawing-extend'].includes(event.target.id)) {
        const style = { color:find('#drawing-color').value, width:Number(find('#drawing-width').value), extend:find('#drawing-extend').value };
        renderer.tools.style=style;
        if (renderer.tools.selected) updateDrawings((settings.drawings || []).map(d=>d.id===renderer.tools.selected?{...d,...style}:d));
        return;
      }
      const row = event.target.closest('[data-indicator-id]');
      if (row) {
        const candidate = structuredClone(settings);
        const indicator = candidate.indicators.find(study => study.id === row.dataset.indicatorId);
        const name = event.target.name;
        indicator[name] = ['visible','includeCurrent'].includes(name) ? event.target.checked : ['period','deviations'].includes(name) ? Number(event.target.value) : event.target.value;
        settings = validateSettings(dataset, candidate);
        renderIndicators(); refreshChart(false); markDirty();
      } else if (['detail-interval','detail-type','detail-scale'].includes(event.target.id)) {
        const key = event.target.id.slice(7);
        settings = validateSettings(dataset, { ...settings, [key]: event.target.value });
        refreshChart(key === 'interval'); markDirty();
      } else if (event.target.id === 'detail-range') {
        range = event.target.value; refreshChart(); markDirty();
      }
    } catch (error) { renderIndicators(); message(error.message, true); }
  }, { signal: abort.signal });

  container.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    try {
      if (button.id === 'drawing-cancel') { renderer.tools.cancel(); find('.drawing-hint').textContent='작성 중인 점을 취소했습니다.'; }
      else if (button.id === 'drawing-undo') { if (drawingHistory.length) updateDrawings(drawingHistory.pop(),false); }
      else if (button.dataset.selectDrawing) { find('#drawing-mode').value='select'; renderer.tools.setMode('select'); renderer.tools.choose(button.dataset.selectDrawing); }
      else if (button.dataset.deleteDrawing) { updateDrawings((settings.drawings || []).filter(d=>d.id!==button.dataset.deleteDrawing)); if(renderer.tools.selected===button.dataset.deleteDrawing) renderer.tools.choose(null); }
      else if (button.id === 'indicator-add') {
        const kind = find('#indicator-kind').value;
        const indicator = { id: crypto.randomUUID(), kind, version: POLICY, period: 20, field: inputFields[0],
          color: COLORS[settings.indicators.length % COLORS.length], panel: 'overlay', visible: true,
          ...(kind === 'bollinger' ? { deviations: 2 } : {}), ...(kind === 'channel' ? { includeCurrent: true } : {}) };
        settings = validateSettings(dataset, { ...settings, indicators: [...settings.indicators, indicator] });
        renderIndicators(); refreshChart(false); markDirty();
      } else if (button.dataset.removeIndicator) {
        settings.indicators = settings.indicators.filter(indicator => indicator.id !== button.dataset.removeIndicator);
        renderIndicators(); refreshChart(false); markDirty();
      } else if (button.id === 'detail-save') {
        button.disabled = true;
        await onSave(structuredClone(settings), range);
        dirty = false; message('이 카드의 설정을 저장했습니다.');
      } else {
        const commands = { older: () => renderer.pan(-1), newer: () => renderer.pan(1), 'zoom-in': () => renderer.zoom(.75), 'zoom-out': () => renderer.zoom(1.3), latest: () => renderer.latest(), reset: () => refreshChart(), export: () => renderer.exportPng() };
        commands[button.dataset.chartCommand]?.();
      }
    } catch (error) { message(error.message, true); }
    finally { if (button.id === 'detail-save') button.disabled = false; }
  }, { signal: abort.signal });

  const observationSection = document.createElement('details');
  observationSection.className = 'analysis-source';
  observationSection.innerHTML = '<summary>관측 데이터 표</summary><div class="observation-table-root"></div>';
  container.append(observationSection);
  const observationTable = mountObservationTable(observationSection.querySelector('.observation-table-root'), dataset, observations);
  renderIndicators();
  refreshChart();
  return { destroy() { observationTable.destroy(); abort.abort(); renderer.destroy(); }, isDirty() { return dirty; } };
}
