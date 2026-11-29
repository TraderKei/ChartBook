import { overviewCards, overviewDatasetIds } from './overview.js';
import { mountObservationTable } from './observation-table.js';
import { refreshDatasets, requestJson, retryCollectionRequest, receiptPage, cachedRead } from './refresh-runner.js';
import { prepareChart, rangeStart, indicatorLabel } from './chart-engine.js';
import { ChartCanvas } from './chart-view.js';
import { mountDetail } from './chart-detail.js';
const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const uid = () => crypto.randomUUID();
const dateLabel = value => value ? value.slice(0, 10) : '기록 없음';
const assetNames = { equity: '주식', index: '지수', future: '선물', fx: '환율', rate: '금리', bond: '채권', economic: '경제지표', commodity: '원자재', crypto: '가상자산', other: '기타' };
const statusNames = { observed: '관측', missing: '결측', closed: '휴장', unreleased: '미발표', failed: '실패', running: '수집 중', completed: '완료' };
let state;
let view = 'book';
let overviewQuery = '';
let selected = sessionStorage.getItem('chartbook-category');
let busy = false;
let refreshRunning = false;
let refreshResults = [];
let csvPreview = null;
let historyFilter = { datasetId: '', status: '', query: '', page: 1 };
const historyTime = value => value ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }) + ' KST' : '—';
let generation = 0;
let cardObserver;
let detailController;
const cardCharts = new Set();
const seriesCache = new Map();
const content = $('#content');
const modal = $('#modal');

function notice(message, error = false) {
  $('#notice').hidden = !message;
  $('#notice').className = error ? 'error' : '';
  $('#notice').textContent = message;
}

function renderRefreshResults() {
  const panel = $('#refresh-results');
  panel.hidden = !refreshResults.length;
  if (!refreshResults.length) return;
  const retryable = refreshResults.filter(result => retryCollectionRequest(result, dataset(result.id), () => 'preview'));
  panel.innerHTML = '<div class="actions"><strong>최근 수집 결과</strong><button data-action="retry-refresh" ' + (refreshRunning || !retryable.length ? 'disabled' : '') + '>실패·확인 필요 다시 시도 (' + retryable.length + ')</button><button data-action="dismiss-refresh" ' + (refreshRunning ? 'disabled' : '') + '>닫기</button></div><ul>' + refreshResults.map(result => {
    const label = result.status === 'completed' ? '완료' : result.receipt?.status === 'failed' ? '실패' : '결과 확인 필요';
    const reason = result.error || result.receipt?.error || '';
    const unavailable = result.status !== 'completed' && !retryCollectionRequest(result, dataset(result.id), () => 'preview');
    return '<li><strong>' + escape(result.name) + '</strong> · ' + label + (reason ? ' · ' + escape(reason) : '') + (unavailable ? ' · 정의 변경/비활성: 라이브러리 설정 확인' : '') + '</li>';
  }).join('') + '</ul><p class="hint">이 목록은 현재 탭에서 유지됩니다. 상세 이력은 갱신 기록에서 확인하세요.</p>';
}

async function api(path, data) {
  return requestJson(path, data, { baseUrl: import.meta.url, csrfToken: state?.csrfToken });
}

async function load() {
  state = await api('/api/state');
  if (!state.workspace.categories.some(category => category.id === selected && !category.archived)) {
    selected = state.workspace.categories.find(category => !category.archived)?.id;
  }
  if (state.notice) notice(state.notice);
  seriesCache.clear();
  render();
}

async function saveWorkspace(change) {
  if (busy) throw new Error('저장 중입니다. 잠시 후 다시 시도해 주세요.');
  busy = true;
  const categories = structuredClone(state.workspace.categories);
  try {
    change(categories);
    state.workspace = await api('/api/workspace', { commandId: uid(), expectedRevision: state.workspace.revision, categories });
    notice('차트북 구성을 저장했습니다.');
    render();
  } catch (error) {
    await load();
    throw error;
  } finally { busy = false; }
}

function category() { return state.workspace.categories.find(item => item.id === selected); }
function dataset(id) { return state.datasets.find(item => item.id === id); }
function synthetic(data) { return data.market === 'SYNTHETIC' || data.tags?.includes('합성'); }

function render() {
  generation++;
  renderRefreshResults();
  for (const chart of cardCharts) chart.destroy();
  cardCharts.clear();
  cardObserver?.disconnect();
  content.setAttribute('aria-busy', 'false');
  $('#categories').innerHTML = state.workspace.categories.filter(item => !item.archived).map(item =>
    `<button class="category-button ${view === 'book' && item.id === selected ? 'active' : ''}" data-action="select-category" data-id="${escape(item.id)}" ${item.id === selected && view === 'book' ? 'aria-current="page"' : ''}><span>▱</span><span class="category-name">${escape(item.name)}</span><b>${item.items.length}</b></button>`).join('');
  for (const [id, name] of [['overview-nav', 'overview'], ['home-nav', 'book'], ['library-nav', 'library'], ['history-nav', 'history'], ['archive-nav', 'archive']]) {
    $(`#${id}`).classList.toggle('active', view === name);
  }
  if (view === 'library') renderLibrary();
  else if (view === 'history') renderHistory();
  else if (view === 'archive') renderArchive();
  else renderBook();
}

function empty(title, description, button) {
  return `<div class="empty"><div class="empty-symbol">▥</div><h2>${escape(title)}</h2><p>${escape(description)}</p>${button || ''}</div>`;
}

function renderBook() {
  const overview = view === 'overview';
  const current = overview ? {name:'전체 차트', items:overviewCards(state.workspace.categories, state.datasets, overviewQuery)} : category();
  content.innerHTML = `<div class="page-heading"><div><h1>${escape(current?.name || '나의 차트북')}</h1><p>지금 관심 있는 시장을 한눈에 살펴보세요.</p></div><div class="actions"><button class="secondary" data-action="manage-categories">카테고리 관리</button>${current ? '<button class="primary" data-action="add-cards">＋ 차트 추가</button>' : '<button class="primary" data-action="new-category">＋ 카테고리 만들기</button>'}</div></div>`;
  if (!current) {
    content.insertAdjacentHTML('beforeend', empty('첫 차트북을 만들어 보세요', '카테고리를 만든 다음 데이터 라이브러리에서 관찰할 차트를 선택하세요.', '<button class="primary" data-action="new-category">카테고리 만들기</button>'));
    return;
  }
  if (overview) {
    content.insertAdjacentHTML('beforeend', '<form id="overview-search" class="toolbar"><label>차트 검색<input type="search" name="query" value="' + escape(overviewQuery) + '" placeholder="카테고리, 이름, 출처, 태그"></label><button type="submit">검색</button><button type="button" data-action="clear-overview">초기화</button></form><div class="toolbar"><span>' + current.items.length + '개 카드 · ' + overviewDatasetIds(current.items).length + '개 데이터셋</span><button data-action="refresh-overview">검색 결과 데이터 새로고침</button></div><p class="hint">보관하지 않은 카테고리의 카드입니다. 카드별 기간·지표·그리기 설정을 유지합니다.</p>');
    $('#overview-search').addEventListener('submit', event => { event.preventDefault(); overviewQuery = new FormData(event.target).get('query'); render(); });
    if (!current.items.length) { content.insertAdjacentHTML('beforeend', empty('표시할 차트가 없습니다', '검색 조건을 바꾸거나 카테고리에 차트를 추가하세요.', '')); return; }
  } else {
  const mixed = new Set(current.items.map(item => item.range)).size > 1;
  content.insertAdjacentHTML('beforeend', `<div class="toolbar"><div class="toolbar-meta"><strong>${current.items.length}개 차트</strong><span>·</span><button class="link" data-action="refresh-all">데이터 새로고침</button></div><div class="periods" aria-label="카테고리 표시 기간">${[['1m','1개월'],['3m','3개월'],['1y','1년'],['all','전체']].map(([key,label]) => `<button data-action="set-range" data-range="${key}" aria-pressed="${!mixed && (current.items[0]?.range || 'all') === key}" class="${!mixed && (current.items[0]?.range || 'all') === key ? 'active' : ''}">${label}</button>`).join('')}</div></div>`);
  if (!current.items.length) {
    content.insertAdjacentHTML('beforeend', empty('이 카테고리에 차트를 추가하세요', '같은 데이터셋을 여러 카테고리에서 서로 다른 기간으로 볼 수 있습니다.', '<button class="primary" data-action="add-cards">데이터셋 선택</button>'));
    return;
  }
  }
  const grid = document.createElement('div');
  grid.className = 'grid';
  grid.innerHTML = current.items.map((item, index) => {
    const data = dataset(item.datasetId);
    let cardHtml = `<article class="chart-card" data-item="${escape(item.id)}"><div class="card-head"><div><h3>${escape(data.name)}</h3><small>${escape(data.providerCode)} · ${escape(data.unit)} ${synthetic(data) ? '<span class="pill synthetic">합성</span>' : ''}</small></div><div class="card-tools"><button data-action="move-card" data-id="${escape(item.id)}" data-direction="-1" aria-label="${escape(data.name)} 앞으로 이동" ${index === 0 ? 'disabled' : ''}>앞</button><button data-action="move-card" data-id="${escape(item.id)}" data-direction="1" aria-label="${escape(data.name)} 뒤로 이동" ${index === current.items.length - 1 ? 'disabled' : ''}>뒤</button><button data-action="remove-card" data-id="${escape(item.id)}" aria-label="${escape(data.name)} 카드 삭제">×</button></div></div><div class="card-values"><strong class="last-value">—</strong><span class="change">불러오는 중</span></div><div class="chart-region"><canvas role="img" aria-label="${escape(data.name)} 시계열 차트"></canvas></div><div class="card-indicators hint"></div><div class="card-status"></div><div class="card-footer"><span class="observed-date">관측 기록 확인 중</span><button data-action="detail" data-id="${escape(item.id)}">크게 보기</button></div></article>`;
    if (overview) cardHtml = cardHtml.replace(/<div class="card-tools">.*?<\/div>/, '<div class="card-tools"><button class="overview-category" data-action="select-category" data-id="' + escape(item.categoryId) + '">' + escape(item.categoryName) + '</button></div>');
    return cardHtml;
  }).join('');
  content.append(grid);
  const renderedGeneration = generation;
  const itemsById = new Map(current.items.map(item => [item.id, item]));
  cardObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const card = entry.target;
      cardObserver.unobserve(card);
      populateCard(card, itemsById.get(card.dataset.item), renderedGeneration).catch(error => {
        if (card.isConnected) { card.querySelector('.card-status').textContent = error.message; card.querySelector('.change').textContent = '조회 실패'; }
      });
    }
  }, { rootMargin: '200px' });
  for (const card of grid.children) cardObserver.observe(card);
}

function fetchSeries(id, full = false) {
  const key = id + ':' + full;
  return cachedRead(seriesCache, key, () => api('/api/series?id=' + encodeURIComponent(id) + (full ? '&scope=detail' : '')));
}

function rawValue(row) { return row?.status === 'observed' ? row.values?.value ?? row.values?.close : null; }
function numeric(row) {
  const raw = rawValue(row);
  return raw === null ? null : Number(raw);
}
function formatValue(raw) {
  if (raw == null) return '—';
  const [integer, decimal] = String(raw).split('.');
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimal ? `.${decimal}` : '');
}

async function populateCard(card, item, renderedGeneration) {
  const result = await fetchSeries(item.datasetId, !!item.chart);
  if (renderedGeneration !== generation || !card.isConnected) return;
  const model = prepareChart(result.dataset, result.observations, item.chart);
  const cds = result.dataset.sourceId === 'IRATES_DTCC';
  const observed = cds ? result.observations.filter(row => row.status === 'observed') : result.observations;
  const latest = observed.at(-1);
  const previous = observed.at(-2);
  card.querySelector('.last-value').textContent = formatValue(rawValue(latest));
  const change = card.querySelector('.change');
  const a = numeric(latest), b = numeric(previous);
  if (a !== null && a !== undefined && b !== null && b !== undefined && Number.isFinite(a) && Number.isFinite(b)) {
    const diff = a - b;
    change.textContent = `${diff > 0 ? '+' : ''}${diff.toLocaleString('en-US', { maximumFractionDigits: 4 })} · 직전 관측 대비`;
    change.classList.add(diff < 0 ? 'negative' : 'positive');
  } else change.textContent = latest ? statusNames[latest.status] : '자료 없음';
  card.querySelector('.observed-date').textContent = `${dateLabel(latest?.period)}${latest ? ' 기준' : ''}`;
  const receipts = state.receipts.filter(receipt => receipt.datasetId === item.datasetId);
  const status = card.querySelector('.card-status');
  const messages = [];
  if (!result.dataset.active) messages.push('수집 비활성');
  if (receipts[0]?.status === 'failed') { messages.push('최근 수집 실패 · 기존 관측 표시'); status.classList.add('error'); }
  if (receipts[0]?.status === 'running') messages.push('수집 중 또는 결과 확인 필요');
  const lastSuccess = receipts.find(receipt => receipt.status === 'completed');
  if (lastSuccess) messages.push(`최근 수집 ${new Date(lastSuccess.finishedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })} KST`);
  if (result.total > 400) messages.push('최근 400개 관측 표시');
  if (result.dataset.sourceId === 'ECB') messages.push('출처 ECB · 1 EUR당 USD');
  if (cds) {
    messages.push('DTCC 공개 체결 기반 · 5년물 · 비체결일 결측');
    if (result.observations.at(-1)?.status === 'missing') messages.push(`최근 자료일 ${dateLabel(latest?.period)}`);
  }
  status.textContent = messages.join(' · ');
  card.querySelector('.card-indicators').textContent = model.indicators.filter(indicator => indicator.visible).map(indicatorLabel).join(' · ');
  const chart = new ChartCanvas(card.querySelector('canvas'), { dataset: result.dataset, compact: true, onError: message => { if (message) status.textContent = message; } });
  cardCharts.add(chart);
  chart.setData(model, Math.max(rangeStart(model.bars, item.range), model.bars.length - 400), model.bars.length);
}

function renderLibrary(query = '') {
  content.innerHTML = `<div class="page-heading"><div><h1>데이터 라이브러리</h1><p>출처가 다른 시계열을 등록하고 차트북에 모아 보세요.</p></div><div class="actions">${!dataset('ecb-usd-per-eur') ? '<button class="secondary" data-action="register-ecb">ECB 환율 등록</button>' : ''}${!dataset('irates-oracle-cds-5y') ? '<button class="secondary" data-action="register-cds" data-id="oracle">Oracle CDS 등록</button>' : ''}${!dataset('irates-coreweave-cds-5y') ? '<button class="secondary" data-action="register-cds" data-id="coreweave">CoreWeave CDS 등록</button>' : ''}<button class="primary" data-action="new-dataset">＋ 데이터셋 등록</button></div></div><div class="toolbar"><input class="search" id="library-search" type="search" placeholder="이름, 자산군, 출처, 태그 검색" aria-label="데이터셋 검색" value="${escape(query)}"><span class="toolbar-meta">${state.datasets.length}개 데이터셋</span></div><div class="library-list" id="library-list"></div>`;
  updateLibraryList(query);
  $('#library-search').addEventListener('input', event => updateLibraryList(event.target.value));
}

function updateLibraryList(query) {
  const matches = state.datasets.filter(data => `${data.name} ${assetNames[data.assetClass]} ${data.providerCode} ${data.sourceId} ${data.tags?.join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  $('#library-list').innerHTML = matches.length ? matches.map(data => `<article class="dataset-row"><div class="dataset-info"><h3>${escape(data.name)} ${synthetic(data) ? '<span class="pill synthetic">합성</span>' : ''} ${!data.active ? '<span class="pill">비활성</span>' : ''}</h3><p>${escape(assetNames[data.assetClass])} · ${escape(data.sourceId)} · ${escape(data.unit)} · ${escape(data.frequency)}</p><p>${escape(data.providerCode)}</p></div><div class="actions"><button class="secondary" data-action="add-one" data-id="${escape(data.id)}">차트북에 추가</button><button data-action="observations" data-id="${escape(data.id)}">관측 데이터</button><button data-action="input-data" data-id="${escape(data.id)}" ${!data.active ? 'disabled' : ''}>자료 입력</button><button data-action="edit-dataset" data-id="${escape(data.id)}">설정</button></div></article>`).join('') : empty('등록된 데이터가 없습니다', '데이터셋을 직접 등록하거나 ECB 환율 계열부터 시작할 수 있습니다.', '');
}

function renderHistory() {
  const ids = [...new Set(state.receipts.map(item => item.datasetId))];
  content.innerHTML = '<div class="page-heading"><div><h1>갱신 기록</h1><p>최근 최대 200개 접수 기록 안에서 검색합니다. 시각은 한국 표준시(KST)입니다.</p></div><button class="secondary" data-action="reload">기록 새로고침</button></div>' +
    '<div class="history-filters"><label>데이터셋<select id="history-dataset"><option value="">전체 데이터셋</option>' + ids.map(id => '<option value="' + escape(id) + '" ' + (historyFilter.datasetId === id ? 'selected' : '') + '>' + escape(dataset(id)?.name || id) + '</option>').join('') + '</select></label>' +
    '<label>상태<select id="history-status">' + [['','전체 상태'],['completed','완료'],['failed','실패'],['running','수집 중 / 확인 필요']].map(([value,label]) => '<option value="' + value + '" ' + (historyFilter.status === value ? 'selected' : '') + '>' + label + '</option>').join('') + '</select></label>' +
    '<label>검색<input id="history-query" type="search" placeholder="이름, 오류 내용, 접수 ID" value="' + escape(historyFilter.query) + '"></label><button data-action="reset-history">필터 초기화</button></div><div id="history-list"></div>';
  // Keep the selection visible even if the latest window no longer contains it.
  if (historyFilter.datasetId && !ids.includes(historyFilter.datasetId)) {
    const option = new Option(dataset(historyFilter.datasetId)?.name || historyFilter.datasetId, historyFilter.datasetId, true, true);
    $('#history-dataset').add(option);
  }
  for (const [selector, key, event] of [['#history-dataset','datasetId','change'],['#history-status','status','change'],['#history-query','query','input']]) {
    $(selector).addEventListener(event, e => { historyFilter[key] = e.target.value; historyFilter.page = 1; renderHistoryRows(); });
  }
  renderHistoryRows();
}

function renderHistoryRows() {
  const result = receiptPage(state.receipts, state.datasets, historyFilter);
  historyFilter.page = result.page;
  const rows = result.items.map(receipt => '<tr><td>' + escape(dataset(receipt.datasetId)?.name || receipt.datasetId) + '</td><td>' + escape(statusNames[receipt.status] || receipt.status) + '</td><td>' + escape(receipt.inserted ?? 0) + ' / ' + escape(receipt.duplicates ?? 0) + '</td><td>' + escape(historyTime(receipt.finishedAt || receipt.startedAt)) + '</td><td class="' + (receipt.error ? 'error-cell' : '') + '">' + escape(receipt.error || receipt.mode) + '</td><td><button data-action="receipt-detail" data-id="' + escape(receipt.requestId) + '">상세</button></td></tr>').join('');
  $('#history-list').innerHTML = '<p role="status">불러온 ' + state.receipts.length + '건 중 ' + result.total + '건 일치</p>' + (rows ? '<div class="table-wrap"><table><thead><tr><th>데이터셋</th><th>상태</th><th>저장 / 중복</th><th>접수 시작 / 완료 시각</th><th>내용</th><th>상세</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : empty('일치하는 갱신 기록이 없습니다', '필터를 변경하거나 기록을 새로고침하세요.', '')) +
    '<div class="actions"><button data-action="history-page" data-direction="-1" ' + (result.page === 1 ? 'disabled' : '') + '>이전</button><span>' + result.page + ' / ' + result.pages + '</span><button data-action="history-page" data-direction="1" ' + (result.page === result.pages ? 'disabled' : '') + '>다음</button></div>';
}

function receiptDetail(id) {
  const receipt = state.receipts.find(item => item.requestId === id);
  if (!receipt) throw new Error('현재 목록에서 접수 기록을 찾지 못했습니다.');
  const fields = [['데이터셋', dataset(receipt.datasetId)?.name || receipt.datasetId], ['접수 ID', receipt.requestId], ['정의 버전', receipt.datasetRevision], ['상태', statusNames[receipt.status] || receipt.status], ['입수 방법', receipt.mode], ['접수 시작', historyTime(receipt.startedAt)], ['완료', historyTime(receipt.finishedAt)], ['저장 건수', receipt.inserted ?? 0], ['중복 건수', receipt.duplicates ?? 0], ['원본 해시', receipt.rawHash || '보존된 원본 없음'], ['오류', receipt.error || '기록 없음']];
  openModal('갱신 기록 상세', '<dl class="receipt-detail">' + fields.map(([name,value]) => '<dt>' + escape(name) + '</dt><dd>' + escape(value ?? '—') + '</dd>').join('') + '</dl>' + (receipt.status === 'running' ? '<p class="hint">수집 중은 완료되지 않은 접수입니다. 현재 실행 중인지 이 기록만으로 판단할 수 없습니다.</p>' : ''));
}

function renderArchive() {
  const archived = state.workspace.categories.filter(item => item.archived);
  content.innerHTML = `<div class="page-heading"><div><h1>보관한 카테고리</h1><p>카드 구성과 표시 기간을 보존한 카테고리입니다.</p></div></div>`;
  content.insertAdjacentHTML('beforeend', archived.length ? archived.map(item => `<div class="archive-row"><div><h3>${escape(item.name)}</h3><small>${item.items.length}개 차트</small></div><button class="secondary" data-action="restore-category" data-id="${escape(item.id)}">복원</button></div>`).join('') : empty('보관한 카테고리가 없습니다', '카테고리 관리에서 사용하지 않는 묶음을 보관할 수 있습니다.', ''));
}

function openModal(title, html, submit) {
  detailController?.destroy(); detailController = null;
  modal.classList.remove('analysis-dialog');
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html + '<p class="form-error" role="alert"></p>';
  if (!modal.open) modal.showModal();
  const form = $('#modal-body form');
  if (form && submit) form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try { await submit(new FormData(form), form); }
    catch (error) { $('#modal-body .form-error').textContent = error.message; }
    finally { button.disabled = false; }
  });
}

function categoryDialog() {
  openModal('카테고리 만들기', '<form><label>카테고리 이름<input name="name" required maxlength="60" placeholder="예: 글로벌 매크로" autofocus></label><div class="dialog-actions"><button type="submit" class="primary">만들기</button></div></form>', async values => {
    const nextId = uid();
    await saveWorkspace(categories => categories.push({ id: nextId, name: values.get('name'), archived: false, items: [] }));
    selected = nextId; view = 'book'; sessionStorage.setItem('chartbook-category', selected); modal.close(); render(); notice('카테고리를 만들었습니다.');
  });
}

function addCardsDialog(preselectedId) {
  const available = state.datasets;
  const categories = state.workspace.categories.filter(item => !item.archived);
  if (!categories.length) { categoryDialog(); return; }
  if (!available.length) { view = 'library'; modal.close(); render(); notice('먼저 데이터셋을 등록해 주세요.'); return; }
  openModal('차트북에 추가', `<form><label>카테고리<select name="category">${categories.map(item => `<option value="${escape(item.id)}" ${item.id === selected ? 'selected' : ''}>${escape(item.name)}</option>`).join('')}</select></label><div class="selection-list">${available.map(data => `<label class="selection-item"><input type="checkbox" name="datasets" value="${escape(data.id)}" ${preselectedId === data.id ? 'checked' : ''}><span>${escape(data.name)}<small>${escape(assetNames[data.assetClass])} · ${escape(data.sourceId)} · ${escape(data.unit)}</small></span></label>`).join('')}</div><div class="dialog-actions"><button type="submit" class="primary">선택한 차트 추가</button></div></form>`, async values => {
    const ids = values.getAll('datasets');
    if (!ids.length) throw new Error('추가할 데이터셋을 선택해 주세요.');
    const targetId = values.get('category');
    await saveWorkspace(items => {
      const target = items.find(item => item.id === targetId);
      for (const datasetId of ids) target.items.push({ id: uid(), datasetId, range: 'all' });
    });
    selected = targetId; view = 'book'; sessionStorage.setItem('chartbook-category', selected); modal.close(); render(); notice(`${ids.length}개 차트를 추가했습니다.`);
  });
}

function manageCategories() {
  openModal('카테고리 관리', `<button class="secondary" data-action="new-category">＋ 새 카테고리</button><div>${state.workspace.categories.map((item,index) => `<div class="category-edit-row"><span>${escape(item.name)} ${item.archived ? '<small>보관 중</small>' : ''}</span><button data-action="move-category" data-id="${escape(item.id)}" data-direction="-1" ${index === 0 ? 'disabled' : ''}>앞</button><button data-action="move-category" data-id="${escape(item.id)}" data-direction="1" ${index === state.workspace.categories.length - 1 ? 'disabled' : ''}>뒤</button><button data-action="rename-category" data-id="${escape(item.id)}">이름</button><button data-action="${item.archived ? 'restore-category' : 'archive-category'}" data-id="${escape(item.id)}">${item.archived ? '복원' : '보관'}</button><button class="danger" data-action="delete-category" data-id="${escape(item.id)}">삭제</button></div>`).join('')}</div>`);
}

function confirmDialog(title, message, action) {
  openModal(title, `<form><p>${escape(message)}</p><div class="dialog-actions"><button class="secondary" type="button" data-action="close">취소</button><button class="danger" type="submit">삭제</button></div></form>`, async () => { await action(); modal.close(); });
}

function datasetDialog(existing) {
  if (existing) {
    openModal('데이터셋 설정', `<form><div class="form-grid"><label class="full">이름<input name="name" required maxlength="100" value="${escape(existing.name)}"></label><label>태그<input name="tags" value="${escape(existing.tags?.join(', ') || '')}"></label><label>수집 상태<select name="active"><option value="true" ${existing.active ? 'selected' : ''}>활성</option><option value="false" ${!existing.active ? 'selected' : ''}>비활성</option></select></label></div><p class="hint">${escape(existing.sourceId)} · ${escape(existing.unit)} · ${escape(existing.frequency)}</p><div class="dialog-actions"><button type="submit" class="primary">설정 저장</button></div></form>`, async values => {
      await api('/api/dataset', { commandId: uid(), expectedRevision: existing.revision, dataset: { ...existing, revision: existing.revision + 1, name: values.get('name'), tags: values.get('tags').split(',').map(value => value.trim()).filter(Boolean), active: values.get('active') === 'true' } });
      modal.close(); await load(); notice('데이터셋 설정을 저장했습니다.');
    }); return;
  }
  openModal('데이터셋 등록', `<form><div class="form-grid"><label class="full">이름<input name="name" required maxlength="100" placeholder="예: 미국 10년 국채 금리"></label><label>자산군<select name="assetClass">${Object.entries(assetNames).map(([key,label])=>`<option value="${key}">${label}</option>`).join('')}</select></label><label>관측 종류<select name="kind"><option value="scalar">단일 값</option><option value="ohlcv">OHLCV</option><option value="close">종가</option><option value="settlement">정산가</option><option value="release">경제지표 발표</option></select></label><label>거래소 / 발행기관<input name="market" required placeholder="예: US Treasury"></label><label>제공자 코드<input name="providerCode" required placeholder="예: US10Y"></label><label>출처<input name="sourceId" required placeholder="자료 제공기관"></label><label>표시 단위<input name="unit" required placeholder="예: %, USD, 지수"></label><label>빈도<select name="frequency"><option value="daily">일별</option><option value="weekly">주별</option><option value="monthly">월별</option><option value="quarterly">분기별</option><option value="irregular">비정기</option></select></label><label>원본 시간대<input name="timeZone" required value="Asia/Seoul"></label><label>소수 자릿수<input name="precision" type="number" min="0" max="30" value="4" required></label><label>선물 계약월<input name="contractMonth" type="month"></label><label>계절조정<select name="seasonalAdjustment"><option value="not-applicable">해당 없음</option><option value="adjusted">계절조정</option><option value="unadjusted">비조정</option></select></label><label>수집 방식<select name="method"><option value="manual">수동 입력</option><option value="csv">CSV 업로드</option></select></label><label>0 허용<select name="allowZero"><option value="false">허용 안 함</option><option value="true">허용</option></select></label><label>음수 허용<select name="allowNegative"><option value="false">허용 안 함</option><option value="true">허용</option></select></label></div><p class="hint">제공자 자동 수집은 ECB 환율 등록에서 시작할 수 있습니다.</p><div class="dialog-actions"><button type="submit" class="primary">등록</button></div></form>`, async values => {
    const data = Object.fromEntries(values);
    data.id = uid(); data.revision = 1; data.active = true;
    data.precision = Number(data.precision); data.allowZero = data.allowZero === 'true'; data.allowNegative = data.allowNegative === 'true';
    data.calendar = 'user-defined'; data.sessionBoundary = '00:00'; data.transformVersion = 'raw-v1'; data.adjustment = 'raw'; data.rights = 'unverified'; data.tags = [];
    if (data.assetClass !== 'future') delete data.contractMonth;
    if (data.kind !== 'release') delete data.seasonalAdjustment;
    await api('/api/dataset', { commandId: uid(), expectedRevision: 0, dataset: data });
    modal.close(); await load(); notice('데이터셋을 등록했습니다. 자료 입력에서 관측값을 추가하세요.');
  });
}

function inputDialog(id) {
  csvPreview = null;
  const data = dataset(id);
  const fields = data.kind === 'ohlcv' ? ['open','high','low','close','volume'] : ['value'];
  openModal('자료 입력', `<p>${escape(data.name)} · ${escape(data.unit)}</p><form><div class="form-grid"><label>거래일 / 대상일<input name="period" type="date" required></label><label>관측 시각 · UTC<input name="observedAt" type="datetime-local" step="1" required></label>${fields.map(field => `<label>${escape(({value:'관측값',open:'시가',high:'고가',low:'저가',close:'종가',volume:'거래량'})[field])}<input name="${field}" inputmode="decimal" ${field === 'volume' ? '' : 'required'}></label>`).join('')}<label>정정 대상 버전<input name="expectedRevision" type="number" min="0" value="0" required></label></div><p class="hint">신규 관측은 버전 0을 사용합니다. 발표 시각은 미확인으로 저장합니다.</p><div class="dialog-actions"><button type="submit" class="primary">관측 저장</button></div></form><hr><label>CSV 업로드<input id="csv-file" type="file" accept=".csv,text/csv"></label><div id="csv-preview" aria-live="polite"></div><p class="hint">UTF-8 CSV · 최대 8 MiB. 필수 열 period, observedAt, ${escape(fields.join(', '))}. 결측 status와 정정 expectedRevision을 지정할 수 있습니다.</p><div class="dialog-actions"><button class="secondary" data-action="preview-csv" data-id="${escape(id)}">CSV 검사·미리보기</button><button class="primary" id="commit-csv" data-action="upload-csv" data-id="${escape(id)}" disabled>검사한 CSV 반영</button>${data.method === 'api' && ['ECB','IRATES_DTCC'].includes(data.sourceId) ? `<button class="secondary" data-action="refresh-one" data-id="${escape(id)}">원본에서 수집</button>` : ''}</div>`, async values => {
    const row = { period: values.get('period'), observedAt: new Date(`${values.get('observedAt')}Z`).toISOString(), publishedAt: null, status: 'observed', expectedRevision: Number(values.get('expectedRevision')), values: Object.fromEntries(fields.map(field => [field, values.get(field) || null])) };
    const result = await api('/api/import/manual', { requestId: uid(), datasetId: id, datasetRevision: data.revision, rows: [row] });
    if (result.status !== 'completed') throw new Error(result.error || '수집 결과를 확인해 주세요.');
    modal.close(); await load(); notice(`${result.inserted}개 관측 저장 · ${result.duplicates}개 중복 제외`);
  });
  $('#csv-file').addEventListener('change', () => { csvPreview = null; $('#commit-csv').disabled = true; $('#csv-preview').textContent = ''; });
}

function collectionRequest(id) {
  const data = dataset(id);
  const to = new Date(); to.setUTCHours(0,0,0,0); to.setUTCDate(to.getUTCDate() + 1);
  const from = new Date(to); from.setUTCFullYear(from.getUTCFullYear() - 1);
  return { requestId: uid(), datasetId: id, datasetRevision: data.revision, from: from.toISOString(), to: to.toISOString() };
}

async function detail(id) {
  const owner = state.workspace.categories.find(group => group.items.some(item => item.id === id));
  const item = owner.items.find(item => item.id === id);
  const result = await fetchSeries(item.datasetId, true);
  openModal(result.dataset.name, '<div id="chart-detail-root"></div>');
  modal.classList.add('analysis-dialog');
  detailController = mountDetail($('#chart-detail-root'), {
    dataset: result.dataset, observations: result.observations, item,
    onSave: (chart, range) => saveWorkspace(categories => {
      const target = categories.find(group => group.id === owner.id)?.items.find(card => card.id === id);
      if (!target) throw new Error('카드가 삭제되었습니다. 다시 열어 주세요.');
      target.chart = chart; target.range = range;
    }),
  });
}

async function action(button) {
  const type = button.dataset.action, id = button.dataset.id;
  if (type === 'clear-overview') { overviewQuery = ''; render(); return; }
  if (type === 'reset-history') { historyFilter = { datasetId: '', status: '', query: '', page: 1 }; renderHistory(); return; }
  if (type === 'history-page') { historyFilter.page += Number(button.dataset.direction); renderHistoryRows(); return; }
  if (type === 'receipt-detail') return receiptDetail(id);
  if (type === 'dismiss-refresh') { if (!refreshRunning) { refreshResults = []; renderRefreshResults(); } return; }
  if (type === 'close') { modal.close(); return; }
  if (type === 'select-category') { selected = id; sessionStorage.setItem('chartbook-category', id); view = 'book'; render(); return; }
  if (type === 'new-category') return categoryDialog();
  if (type === 'add-cards' || type === 'add-one') return addCardsDialog(id);
  if (type === 'manage-categories') return manageCategories();
  if (type === 'new-dataset') return datasetDialog();
  if (type === 'edit-dataset') return datasetDialog(dataset(id));
  if (type === 'input-data') return inputDialog(id);
  if (type === 'observations') {
    const result = await fetchSeries(id, true);
    openModal('관측 데이터', '<div id="observation-table-root"></div>');
    modal.classList.add('analysis-dialog');
    detailController = mountObservationTable($('#observation-table-root'), result.dataset, result.observations);
    return;
  }
  if (type === 'detail') return detail(id);
  if (type === 'reload') return load();
  if (type === 'register-ecb') {
    await api('/api/ecb/register', { commandId: uid() }); await load(); notice('ECB 환율을 등록했습니다. 자료 입력에서 수집할 수 있습니다.'); return;
  }
  if (type === 'register-cds') {
    await api('/api/cds/register', { commandId: uid(), name: id }); await load(); notice('CDS 계열을 등록했습니다. 자료 입력에서 수집할 수 있습니다.'); return;
  }
  if (type === 'remove-card') {
    return confirmDialog('카드 삭제', '이 카테고리에서 카드를 삭제합니다. 원본 데이터셋은 라이브러리에 보존됩니다.', () => saveWorkspace(categories => {
      const current = categories.find(item => item.id === selected); current.items = current.items.filter(item => item.id !== id);
    }));
  }
  if (type === 'delete-category') {
    return confirmDialog('카테고리 삭제', '이 카테고리의 카드 배치를 삭제합니다. 데이터셋과 다른 카테고리는 보존됩니다.', async () => {
      await saveWorkspace(categories => categories.splice(categories.findIndex(item => item.id === id), 1));
      if (selected === id) selected = state.workspace.categories.find(item => !item.archived)?.id;
      render();
    });
  }
  if (type === 'rename-category') {
    const item = state.workspace.categories.find(item => item.id === id);
    return openModal('카테고리 이름 변경', `<form><label>이름<input name="name" required maxlength="60" value="${escape(item.name)}"></label><div class="dialog-actions"><button class="primary" type="submit">저장</button></div></form>`, async values => {
      await saveWorkspace(categories => { categories.find(item => item.id === id).name = values.get('name'); }); modal.close();
    });
  }
  if (type === 'move-card' || type === 'move-category') {
    await saveWorkspace(categories => {
      const list = type === 'move-category' ? categories : categories.find(item => item.id === selected).items;
      const index = list.findIndex(item => item.id === id), target = index + Number(button.dataset.direction);
      if (target >= 0 && target < list.length) [list[index],list[target]] = [list[target],list[index]];
    });
    if (type === 'move-category') manageCategories(); return;
  }
  if (type === 'archive-category' || type === 'restore-category') {
    await saveWorkspace(categories => { categories.find(item => item.id === id).archived = type === 'archive-category'; });
    if (type === 'archive-category' && selected === id) selected = state.workspace.categories.find(item => !item.archived)?.id;
    render(); if (modal.open) manageCategories(); return;
  }
  if (type === 'set-range') {
    await saveWorkspace(categories => { for (const item of categories.find(item => item.id === selected).items) item.range = button.dataset.range; }); return;
  }
  if (type === 'preview-csv') {
    const input = $('#csv-file'), file = input.files[0];
    csvPreview = null; $('#commit-csv').disabled = true;
    if (!file) throw new Error('CSV 파일을 선택해 주세요.');
    if (file.size > 8 * 1024 * 1024) throw new Error('8 MiB 이하의 파일을 선택해 주세요.');
    const base64 = await new Promise((resolve,reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); });
    const definition = dataset(id);
    const request = { datasetId: id, datasetRevision: definition.revision, base64 };
    const result = await api('/api/import/csv/preview', request);
    if (!input.isConnected || input.files[0] !== file) return;
    $('#csv-preview').innerHTML = '<p><strong>' + (result.valid ? '검사 통과' : '검사 실패') + '</strong> · ' + result.count + '개 관측 · 저장하지 않았습니다.</p>' +
      (result.errors.length ? '<ul>' + result.errors.map(error => '<li>' + escape(error) + '</li>').join('') + '</ul>' : '') +
      (result.errorCount > result.errors.length ? '<p>오류 ' + result.errorCount + '건 중 첫 20건만 표시합니다.</p>' : '') +
      '<p class="hint">샘플은 최대 10개입니다. 기존 관측과 중복·정정 충돌은 최종 저장 시 확인합니다.</p>' +
      '<div class="table-wrap"><table><thead><tr><th>대상일</th><th>관측 시각 UTC</th><th>상태</th><th>값</th></tr></thead><tbody>' + result.samples.map(row => '<tr><td>' + escape(row.period) + '</td><td>' + escape(row.observedAt) + '</td><td>' + escape(statusNames[row.status] || row.status) + '</td><td>' + escape(row.values ? Object.entries(row.values).map(([key,value]) => key + ': ' + (value ?? '—')).join(' / ') : '—') + '</td></tr>').join('') + '</tbody></table></div>';
    if (result.valid) { csvPreview = { ...request, requestId: uid(), file }; $('#commit-csv').disabled = false; }
    return;
  }
  if (type === 'upload-csv') {
    if (!csvPreview || csvPreview.datasetId !== id || csvPreview.file !== $('#csv-file').files[0]) throw new Error('선택한 CSV를 먼저 검사해 주세요.');
    const {file, ...request} = csvPreview;
    const result = await api('/api/import/csv', request);
    if (result.status !== 'completed') {
      if (result.status === 'failed') { csvPreview = null; $('#commit-csv').disabled = true; }
      throw new Error(result.error || '수집 결과를 확인해 주세요.');
    }
    csvPreview = null; modal.close(); await load(); notice(`${result.inserted}개 관측 저장 · ${result.duplicates}개 중복 제외`); return;
  }
  if (type === 'refresh-one' || type === 'refresh-all' || type === 'refresh-overview' || type === 'retry-refresh') {
    if (refreshRunning) { notice('이미 데이터를 수집하고 있습니다. 완료 후 다시 시도해 주세요.'); return; }
    const retry = type === 'retry-refresh';
    const retryJobs = new Map(retry ? refreshResults.map(result => [result.id, retryCollectionRequest(result, dataset(result.id), uid)]).filter(([, request]) => request) : []);
    const ids = retry ? [...retryJobs.keys()] : type === 'refresh-one' ? [id] : type === 'refresh-overview' ? overviewDatasetIds(overviewCards(state.workspace.categories, state.datasets, overviewQuery)) : [...new Set(category().items.map(item => item.datasetId))];
    const supported = ids.filter(key => dataset(key)?.active && ['ECB','IRATES_DTCC'].includes(dataset(key).sourceId) && dataset(key).method === 'api');
    if (!supported.length) { notice('자동 수집 가능한 데이터가 없습니다. 자료 입력에서 CSV 또는 수동 입력을 사용하세요.'); return; }
    const names = new Map(supported.map(key => [key, dataset(key).name]));
    const requests = new Map(supported.map(key => [key, retry ? retryJobs.get(key) : collectionRequest(key)]));
    const inputModal = modal.open && type === 'refresh-one' ? $('#modal-body').firstElementChild : null;
    refreshRunning = true;
    renderRefreshResults();
    try {
      const results = await refreshDatasets(supported, key => api('/api/refresh', requests.get(key)), progress => {
        notice(`수집 중 · ${progress.completed + 1}/${progress.total} · ${names.get(progress.id)}`);
      });
      const enriched = results.map(result => ({...result, name: names.get(result.id), request: requests.get(result.id)}));
      refreshResults = retry ? refreshResults.map(result => enriched.find(next => next.id === result.id) || result) : enriched;
      renderRefreshResults();
      if (inputModal && modal.open && $('#modal-body').firstElementChild === inputModal) modal.close();
      let reloadError = '';
      try { await load(); } catch { reloadError = ' · 화면 조회 실패: 기록 새로고침으로 결과를 확인하세요.'; }
      const failures = results.filter(result => result.status !== 'completed');
      const completed = results.length - failures.length;
      const inserted = results.reduce((sum, result) => sum + (result.status === 'completed' ? (result.receipt.inserted || 0) : 0), 0);
      const skipped = ids.length - supported.length;
      const details = failures.map(result => `${names.get(result.id)}: ${result.error || result.receipt?.error || '완료 여부 확인 필요'}`).join(' / ');
      notice(`수집 종료 · 성공 ${completed}개 · 실패/확인 필요 ${failures.length}개 · ${inserted}개 관측 저장${skipped ? ` · 수동/비활성 ${skipped}개 제외` : ''}${details ? ' · ' + details : ''}${reloadError}`, failures.length > 0 || !!reloadError);
    } finally { refreshRunning = false; renderRefreshResults(); }
  }
}

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled || busy) return;
  button.disabled = true;
  try { await action(button); }
  catch (error) {
    if (modal.open && $('#modal-body .form-error')) $('#modal-body .form-error').textContent = error.message;
    else notice(error.message, true);
  } finally { button.disabled = button.dataset.action === 'upload-csv' && !csvPreview; }
});

modal.addEventListener('close', () => { detailController?.destroy(); detailController = null; });
$('#close-modal').onclick = () => modal.close();
$('#add-category').onclick = categoryDialog;
$('#overview-nav').onclick = () => { view = 'overview'; render(); };
$('#home-nav').onclick = () => { view = 'book'; render(); };
$('#library-nav').onclick = () => { view = 'library'; render(); };
$('#history-nav').onclick = async () => { view = 'history'; try { await load(); } catch (error) { notice(error.message, true); } };
$('#archive-nav').onclick = () => { view = 'archive'; render(); };
$('#today').textContent = new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
load().catch(error => { content.innerHTML = empty('차트북을 불러오지 못했습니다', error.message, '<button class="primary" data-action="reload">다시 시도</button>'); });
