/** A read-only projection: each placement retains its own chart settings. */
export function overviewCards(categories, datasets, query = '') {
  const byId = new Map(datasets.map(data => [data.id, data]));
  const needle = query.trim().toLowerCase();
  return categories.filter(category => !category.archived).flatMap(category =>
    category.items.filter(item => {
      const data = byId.get(item.datasetId);
      return data && [category.name, data.name, data.providerCode, data.sourceId, ...(data.tags || [])]
        .join(' ').toLowerCase().includes(needle);
    }).map(item => ({...item, categoryId: category.id, categoryName: category.name})));
}

export function overviewDatasetIds(cards) {
  return [...new Set(cards.map(card => card.datasetId))];
}
