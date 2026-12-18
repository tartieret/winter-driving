import { describe, expect, it } from 'vitest';
import { markerColour, TELEMETRY_HEIGHT_PX, telemetryRows, TimeAxis } from './telemetry';

describe('TimeAxis', () => {
  const axis = new TimeAxis(2, 12, 100, 600);

  it('maps the run onto the plot and back', () => {
    expect(axis.x(2)).toBe(100);
    expect(axis.x(12)).toBe(600);
    expect(axis.x(7)).toBe(350);
    expect(axis.time(350)).toBe(7);
  });

  it('clamps a pointer outside the plot to the run', () => {
    expect(axis.time(0)).toBe(2);
    expect(axis.time(9999)).toBe(12);
  });

  it('copes with a run of one snapshot', () => {
    const single = new TimeAxis(3, 3, 100, 600);
    expect(single.x(3)).toBe(100);
    expect(single.time(400)).toBe(3);
  });
});

describe('telemetryRows', () => {
  it('stacks the six rows in order without overlap, inside the strip', () => {
    const rows = telemetryRows(TELEMETRY_HEIGHT_PX);
    expect(rows.map((r) => r.id)).toEqual(['speed', 'steer', 'pedals', 'slip', 'yaw', 'aids']);
    for (let i = 1; i < rows.length; i++) {
      const above = rows[i - 1] as (typeof rows)[number];
      expect((rows[i] as (typeof rows)[number]).top).toBeGreaterThan(above.top + above.height);
    }
    const last = rows[rows.length - 1] as (typeof rows)[number];
    expect(last.top + last.height).toBeLessThan(TELEMETRY_HEIGHT_PX);
    // Each of the three aid lanes is tall enough for its label.
    expect(last.height / 3).toBeGreaterThanOrEqual(11);
  });
});

describe('markerColour', () => {
  it('tells a correct reaction from a wrong one', () => {
    expect(markerColour({ kind: 'reaction', correct: true })).not.toBe(
      markerColour({ kind: 'reaction', correct: false }),
    );
  });
});
