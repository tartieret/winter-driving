import { describe, expect, it } from 'vitest';
import { formatGear, formatSpeedKmh, pedalPct, steerBar } from './previewHud';

describe('preview HUD formatting', () => {
  it('shows the speed in whole km/h, never negative', () => {
    expect(formatSpeedKmh(0)).toBe('0');
    expect(formatSpeedKmh(10)).toBe('36');
    expect(formatSpeedKmh(27.78)).toBe('100');
    expect(formatSpeedKmh(-1)).toBe('0');
  });

  it('names neutral and reverse', () => {
    expect(formatGear(0)).toBe('N');
    expect(formatGear(-1)).toBe('R');
    expect(formatGear(3)).toBe('3');
  });

  it('grows the steering bar from the centre, to the left for a left steer (+)', () => {
    expect(steerBar(0)).toEqual({ leftPct: 50, widthPct: 0 });
    expect(steerBar(1)).toEqual({ leftPct: 0, widthPct: 50 });
    expect(steerBar(-0.5)).toEqual({ leftPct: 50, widthPct: 25 });
    expect(steerBar(-3)).toEqual({ leftPct: 50, widthPct: 50 });
  });

  it('clamps pedal bars to 0..100 %', () => {
    expect(pedalPct(0.25)).toBe(25);
    expect(pedalPct(2)).toBe(100);
    expect(pedalPct(-1)).toBe(0);
  });
});
