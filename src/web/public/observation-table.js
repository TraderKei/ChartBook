const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statuses = {observed:'관측',missing:'결측',closed:'휴장',unreleased:'미발표',failed:'실패'};

export function observationPage(rows, {from='',to='',status='',query='',page=1} = {}) {
  const error = from && to && from > to ? '시작일은 종료일보다 늦을 수 없습니다.' : '';
  const needle = query.trim().toLowerCase();
  const matches = error ? [] : rows.filter(row => (!from || row.period >= from) && (!to || row.period <= to) &&
    (!status || row.status === status) && [row.period,row.observedAt,row.sourceId,...Object.values(row.values || {})].join(' ').toLowerCase().includes(needle))
    .sort((a,b) => b.observedAt.localeCompare(a.observedAt));
  const pages = Math.max(1,Math.ceil(matches.length/25));
  const current = Math.min(pages,Math.max(1,Number.isInteger(page)?page:1));
  return {items:matches.slice((current-1)*25,current*25),total:matches.length,page:current,pages,error};
}

export function mountObservationTable(container, dataset, rows) {
  const abort = new AbortController();
  let filter = {from:'',to:'',status:'',query:'',page:1};
  const fields = dataset.kind === 'ohlcv' ? ['open','high','low','close','volume'] : ['value'];
  const names = {open:'시가',high:'고가',low:'저가',close:'종가',volume:'거래량',value:'값'};
  container.innerHTML = `<p class="hint">${escape(dataset.name)} · 가격/값 단위 ${escape(dataset.unit)} · 원본 주기의 최신 이용 가능 버전 ${rows.length}건입니다. 차트의 봉 집계·확대 범위와 독립적이며 전체 정정 이력은 아닙니다. 시각은 UTC입니다.</p>
    <div class="observation-filters"><label>대상일 시작<input type="date" name="from"></label><label>대상일 종료<input type="date" name="to"></label>
    <label>상태<select name="status"><option value="">전체 상태</option>${Object.entries(statuses).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select></label>
    <label>검색<input type="search" name="query" placeholder="날짜, 값, 출처"></label><button type="button" data-table-reset>초기화</button></div>
    <div class="observation-rows"></div>`;
  const output = container.querySelector('.observation-rows');
  function render() {
    const result = observationPage(rows,filter); filter.page=result.page;
    output.innerHTML = `<p role="status">${result.error ? escape(result.error) : `${result.total}건 일치 · ${result.page} / ${result.pages} 페이지`}</p>
      <div class="table-wrap"><table><thead><tr><th>대상일</th><th>관측 시각 UTC</th><th>상태</th>${fields.map(field=>`<th>${names[field]}</th>`).join('')}<th>정정 버전</th><th>출처 상세</th></tr></thead>
      <tbody>${result.items.map(row=>`<tr><td>${escape(row.period)}</td><td>${escape(row.observedAt)}</td><td>${escape(statuses[row.status] || row.status)}</td>${fields.map(field=>`<td>${escape(row.status==='observed' ? row.values?.[field] ?? '—' : '—')}</td>`).join('')}<td>${escape(row.revision)}</td><td><details><summary>보기</summary><dl class="observation-source"><dt>출처</dt><dd>${escape(row.sourceId)}</dd><dt>발표 UTC</dt><dd>${escape(row.publishedAt || '미확인')}</dd><dt>수신 UTC</dt><dd>${escape(row.receivedAt)}</dd><dt>데이터셋 정의 버전</dt><dd>${escape(row.datasetRevision)}</dd><dt>관측 ID</dt><dd>${escape(row.id)}</dd><dt>원본 참조</dt><dd>${escape(row.rawReference)}</dd></dl></details></td></tr>`).join('')}</tbody></table></div>
      ${!result.items.length ? '<p>조건에 맞는 관측이 없습니다.</p>' : ''}
      <div class="actions"><button type="button" data-table-page="-1" ${result.page===1?'disabled':''}>이전</button><button type="button" data-table-page="1" ${result.page===result.pages?'disabled':''}>다음</button></div>`;
  }
  container.addEventListener('input',event=>{
    if(!['from','to','status','query'].includes(event.target.name))return;
    filter[event.target.name]=event.target.value;filter.page=1;render();
  },{signal:abort.signal});
  container.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button || button.disabled)return;
    if(button.hasAttribute('data-table-reset')){
      filter={from:'',to:'',status:'',query:'',page:1};
      for(const input of container.querySelectorAll('input,select'))input.value='';render();
    } else if(button.dataset.tablePage){filter.page+=Number(button.dataset.tablePage);render();}
  },{signal:abort.signal});
  render();return {destroy(){abort.abort();}};
}
