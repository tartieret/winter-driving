import { describe, expect, it } from 'vitest';
import { FrameStats, formatFrameStats } from './frameStats';

describe('FrameStats', () => {
  it('has no figures before the first frame', () => {
    expect(new FrameStats().summary()).toBeNull();
  });

  it('gives the frame rate from the intervals and the mean and 95th percentile cost', () => {
    const stats = new FrameStats(100);
    stats.record(undefined, 1, 0.5);
    for (let i = 1; i < 100; i++) stats.record(1 / 50, i === 99 ? 20 : 2, 1);
    const summary = stats.summary();
    expect(summary?.frames).toBe(100);
    expect(summary?.fps).toBeCloseTo(50, 6);
    expect(summary?.meanCostMs).toBeCloseTo((1 + 98 * 2 + 20) / 100, 9);
    expect(summary?.p95CostMs).toBe(2);
    expect(summary?.meanRenderMs).toBeCloseTo((0.5 + 99) / 100, 9);
  });

  it('keeps only the last frames of its window', () => {
    const stats = new FrameStats(3);
    for (const cost of [100, 100, 1, 2, 3]) stats.record(1 / 60, cost, 0);
    const summary = stats.summary();
    expect(summary?.frames).toBe(3);
    expect(summary?.meanCostMs).toBeCloseTo(2, 9);
    expect(summary?.p95CostMs).toBe(3);
  });

  it('forgets every frame on reset', () => {
    const stats = new FrameStats();
    stats.record(1 / 60, 5, 1);
    stats.reset();
    expect(stats.summary()).toBeNull();
  });

  it('formats one readout line', () => {
    expect(
      formatFrameStats({ fps: 60, meanCostMs: 4.2, p95CostMs: 6.1, meanRenderMs: 3, frames: 120 }),
    ).toBe(
      '60.0 fps, 4.20 ms main thread per frame (95th percentile 6.10 ms, render call 3.00 ms)',
    );
    expect(
      formatFrameStats(
        { fps: 60, meanCostMs: 4.2, p95CostMs: 6.1, meanRenderMs: 3, frames: 120 },
        { calls: 85, triangles: 120000 },
      ),
    ).toMatch(/render call 3\.00 ms\), 85 draw calls, 120000 triangles$/);
  });
});
