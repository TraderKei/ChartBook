import { validateSettings } from '../chart/engine.js';
function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error('잘못된 항목 ID입니다.');
  return value;
}

export function normalizeCategories(categories, lookupDataset) {
      if (!Array.isArray(categories) || categories.length > 100) throw new Error('카테고리는 100개까지 저장할 수 있습니다.');
      const ids = new Set();
      let count = 0;
      const uniqueId = value => {
        id(value);
        if (ids.has(value)) throw new Error('카테고리 또는 카드 ID가 중복됐습니다.');
        ids.add(value);
        return value;
      };
      const normalized = categories.map(category => {
        if (typeof category.name !== 'string' || !category.name.trim() || category.name.trim().length > 60) throw new Error('카테고리 이름은 1~60자로 입력해 주세요.');
        if (typeof category.archived !== 'boolean' || !Array.isArray(category.items)) throw new Error('잘못된 카테고리 형식입니다.');
        return {
          id: uniqueId(category.id), name: category.name.trim(), archived: category.archived,
          items: category.items.map(item => {
            if (++count > 2000) throw new Error('카드는 총 2,000개까지 저장할 수 있습니다.');
            const dataset = lookupDataset(item.datasetId);
            if (!dataset) throw new Error('데이터셋을 찾을 수 없습니다.');
            if (!['all', '1m', '3m', '1y'].includes(item.range)) throw new Error('지원하지 않는 차트 기간입니다.');
            const result = { id: uniqueId(item.id), datasetId: item.datasetId, range: item.range };
            if (item.chart !== undefined) result.chart = validateSettings(dataset, item.chart);
            return result;
          }),
        };
      });
  return normalized;
}
