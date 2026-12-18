import { describe, expect, it } from 'vitest';
import { MARKER_KINDS } from '../coach/telemetry';
import {
  markerColour,
  TELEMETRY_COLOURS,
  TELEMETRY_HEIGHT_PX,
  TELEMETRY_MAX_HEIGHT_PX,
  telemetryHeight,
  telemetryRows,
  TimeAxis,
} from './telemetry';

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
    // At 1280x800 the slip and yaw rows, the ones read most closely, get at least 40 px.
    for (const id of ['slip', 'yaw'] as const) {
      expect(rows.find((r) => r.id === id)?.height).toBeGreaterThanOrEqual(40);
    }
  });
});

describe('telemetryHeight', () => {
  it('takes about a third of the view, from the 1280x800 height to the cap', () => {
    expect(telemetryHeight(800)).toBe(TELEMETRY_HEIGHT_PX);
    expect(telemetryHeight(600)).toBe(TELEMETRY_HEIGHT_PX);
    expect(telemetryHeight(1080)).toBeGreaterThan(TELEMETRY_HEIGHT_PX);
    expect(telemetryHeight(1080)).toBeLessThanOrEqual(TELEMETRY_MAX_HEIGHT_PX);
    expect(telemetryHeight(2160)).toBe(TELEMETRY_MAX_HEIGHT_PX);
  });
});

describe('markerColour', () => {
  it('gives every marker of the legend its own colour', () => {
    const colours = MARKER_KINDS.flatMap((kind) =>
      kind === 'reaction'
        ? [markerColour({ kind, correct: true }), markerColour({ kind, correct: false })]
        : [markerColour({ kind })],
    );
    expect(new Set(colours).size).toBe(colours.length);
  });

  it('keeps the skid and back-in-control markers apart from the traces they cross', () => {
    const C = TELEMETRY_COLOURS;
    expect(markerColour({ kind: 'skid' })).not.toBe(C.brake);
    expect(markerColour({ kind: 'skid' })).not.toBe(C.esc);
    expect(markerColour({ kind: 'recovery' })).not.toBe(C.steer);
    expect(markerColour({ kind: 'pumping' })).not.toBe(C.abs);
  });
});
