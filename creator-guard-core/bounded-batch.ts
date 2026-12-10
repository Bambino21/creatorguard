export async function processInBatches<T, R>(
  items: readonly T[],
  processItem: (item: T, index: number) => Promise<R>,
  batchSize = 10,
): Promise<R[]> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10) {
    throw new Error('El tamaño de lote debe estar entre 1 y 10.');
  }
  const results: R[] = [];
  for (let offset = 0; offset < items.length; offset += batchSize) {
    const batch = items.slice(offset, offset + batchSize);
    const outcomes = await Promise.allSettled(
      batch.map((item, index) => processItem(item, offset + index)),
    );
    const error = outcomes.find((outcome) => outcome.status === 'rejected');
    if (error?.status === 'rejected') throw error.reason;
    for (const outcome of outcomes) {
      if (outcome.status === 'fulfilled') results.push(outcome.value);
    }
  }
  return results;
}
