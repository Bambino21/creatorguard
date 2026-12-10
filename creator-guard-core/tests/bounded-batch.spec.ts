import { describe, expect, it } from 'vitest';
import { processInBatches } from '../bounded-batch';

describe('bounded processing', () => {
  it('keeps at most ten operations active and preserves input order', async () => {
    let active = 0;
    let maxActive = 0;
    const inputs = Array.from({ length: 25 }, (_, index) => index);
    const output = await processInBatches(inputs, async (value, index) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, (10 - value % 10)));
      active -= 1;
      return `${value}:${index}`;
    });
    expect(maxActive).toBe(10);
    expect(output).toEqual(inputs.map((value) => `${value}:${value}`));
  });

  it('waits for the whole batch to settle before reporting a failure', async () => {
    const completed: number[] = [];
    await expect(processInBatches([0, 1, 2], async (value) => {
      if (value === 0) throw new Error('failed');
      await new Promise((resolve) => setTimeout(resolve, 5));
      completed.push(value);
      return value;
    })).rejects.toThrow('failed');
    expect(completed.sort()).toEqual([1, 2]);
  });

  it('rejects invalid batch sizes', async () => {
    await expect(processInBatches([], async (value) => value, 11)).rejects.toThrow();
    await expect(processInBatches([], async (value) => value, 0)).rejects.toThrow();
  });
});
