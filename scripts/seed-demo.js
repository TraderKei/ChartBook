import { resolve } from 'node:path';
import { ChartbookStore } from '../src/data/store.js';
import { WorkspaceRepository } from '../src/data/workspace.js';
import { importManual } from '../src/data/imports.js';

// Deterministic synthetic series, explicitly labelled in every view and stored separately.
const definitions = [
  ['sp500', 'S&P 500', 'index', 'SPX', '지수', 5800, 430, 110],
  ['us10y', '미국 10년 국채 금리', 'rate', 'US10Y', '%', 4.1, .25, .16],
  ['usdkrw', '달러 / 원', 'fx', 'USD/KRW', 'KRW per USD', 1360, 30, 18],
  ['gold', '금 선물', 'future', 'GOLD DEC 2026', 'USD / oz', 2650, 280, 65],
  ['nasdaq', 'NASDAQ 100', 'index', 'NDX', '지수', 19800, 1700, 480],
  ['oil', 'WTI 원유 선물', 'future', 'WTI DEC 2026', 'USD / barrel', 74, -9, 3.5],
  ['ohlcv', 'OHLCV 가격 분석 예시', 'index', 'DEMO-OHLCV', '지수', 100, 25, 5],
];
const store = new ChartbookStore(resolve(process.env.CHARTBOOK_DB || '.chartbook/demo.sqlite'));
try {
  for (const [key, name, assetClass, providerCode, unit, base, trend, amplitude] of definitions) {
    const id = `demo-${key}`;
    if (!store.dataset(id)) store.saveDataset(`demo-create-${key}`, {
      id, revision: 1, name, assetClass, providerCode, unit, market: 'SYNTHETIC',
      kind: key === 'ohlcv' ? 'ohlcv' : 'scalar', frequency: 'daily', method: 'manual', sourceId: '합성 예시',
      timeZone: 'UTC', calendar: 'synthetic weekdays', sessionBoundary: '00:00',
      transformVersion: 'demo-v1', adjustment: 'raw', rights: 'user-owned', precision: 4,
      allowZero: false, allowNegative: false, active: true, tags: ['합성', '미리보기'],
      ...(assetClass === 'future' ? { contractMonth: '2026-12' } : {}),
    });
    const rows = [];
    const day = new Date('2026-06-15T00:00:00Z');
    while (rows.length < 110) {
      if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) {
        const index = rows.length;
        const value = base + trend * index / 109 + Math.sin(index * .16) * amplitude + Math.sin(index * 1.47) * amplitude * .15;
        rows.push({ period: day.toISOString().slice(0, 10), observedAt: day.toISOString(), publishedAt: day.toISOString(), status: 'observed', values: { value: value.toFixed(assetClass === 'rate' ? 3 : 2) } });
      }
      day.setUTCDate(day.getUTCDate() + 1);
    }
    if (key === 'ohlcv') for (const [index, row] of rows.entries()) {
      const close = Number(row.values.value), open = close + Math.sin(index) * 2;
      row.values = { open: open.toFixed(2), high: (Math.max(open, close) + 2).toFixed(2), low: (Math.min(open, close) - 2).toFixed(2), close: close.toFixed(2), volume: String(1000 + index * 10) };
    }
    const receipt = importManual(store, { requestId: `demo-import-v1-${key}`, datasetId: id, datasetRevision: 1, rows });
    if (receipt.status !== 'completed') throw new Error(receipt.error);
  }
  const workspace = new WorkspaceRepository(store);
  if (workspace.read().revision === 0) workspace.save({ commandId: 'demo-workspace', expectedRevision: 0,
    categories: [
      { id: 'demo-global', name: '글로벌 매크로', archived: false, items: definitions.map(([key]) => ({ id: `global-${key}`, datasetId: `demo-${key}`, range: 'all' })) },
      { id: 'demo-equities', name: '주식 시장', archived: false, items: ['sp500','nasdaq'].map(key => ({ id: `equity-${key}`, datasetId: `demo-${key}`, range: '3m' })) },
      { id: 'demo-rates', name: '금리와 환율', archived: false, items: ['us10y','usdkrw'].map(key => ({ id: `rate-${key}`, datasetId: `demo-${key}`, range: 'all' })) },
    ],
  });
  console.log('합성 데이터셋 7개를 준비했습니다. 기존 차트북 구성은 유지합니다.');
} finally { store.close(); }
