/**
 * Input calibration values (docs/spec.md, section 7). Every smoothing rate, dead zone and curve of
 * the input layer lives here, in one place. Values the spec does not set are recorded in
 * `docs/owner-review.md` (R4; the mouse's in R37); change them there and here together.
 *
 * Steering is in normalised units: 1 = full lock, the steering wheel at
 * `FULL_LOCK_STEERING_WHEEL_DEG` (spec 4.4: steering ratio 15:1 times 35° of road-wheel angle).
 */

/** Steering wheel angle at full lock, degrees (spec 4.4: 15 × 35°). */
export const FULL_LOCK_STEERING_WHEEL_DEG = 15 * 35;

export interface InputTuning {
  gamepad: {
    /** Axis values whose magnitude is under this read as zero (spec 7). Dimensionless. */
    deadZone: number;
    /** Exponent of the response curve y = sign(x)·|x|^exponent (spec 7). */
    curveExponent: number;
    /** Steering wheel rate limit, degrees per second at the wheel (spec 7). */
    steeringWheelRateDegPerS: number;
    /**
     * Difference of any shaped gamepad value (after dead zone and curve) from the values saved when
     * the keyboard took over, beyond which the gamepad takes back. Dimensionless. A held value never
     * switches.
     */
    switchEpsilon: number;
  };
  keyboard: {
    /** Time for the steering to ramp from centre to the current range, s. */
    steerRampTimeS: number;
    /** Time for the steering to return from the current range to centre, s. */
    steerReturnTimeS: number;
    /** Cap on any keyboard steering rate, degrees per second at the wheel. */
    steeringWheelRateLimitDegPerS: number;
    /** Speed up to which the keyboard reaches full lock, km/h (spec 7). */
    fullRangeUpToKmh: number;
    /** Speed from which the keyboard range stays at `minRange`, km/h (spec 7). */
    minRangeFromKmh: number;
    /** Keyboard steering range at and above `minRangeFromKmh`, share of full lock (spec 7). */
    minRange: number;
    /** Time for a pedal to go from released to full, s (spec 7). */
    pedalApplyTimeS: number;
    /** Time for a pedal to go from full to released, s. */
    pedalReleaseTimeS: number;
    /** Pedal cap while Shift is held, 0..1 (spec 7). */
    shiftCap: number;
  };
  /** Mouse steering (spec 7: horizontal position maps linearly to steering). */
  mouse: {
    /**
     * Distance of the pointer from the centre of the view at which the steering reaches full lock,
     * share of half the view's width. Linear in between; beyond it the steering stays at full lock.
     */
    fullLockShareOfHalfWidth: number;
    /** Steering wheel rate limit, degrees per second at the wheel (the gamepad's, spec 7). */
    steeringWheelRateDegPerS: number;
    /**
     * Change of the pointer's steering request (share of full lock) from the value saved when
     * another device took over, beyond which the mouse takes back. A pointer at rest never switches.
     */
    switchEpsilon: number;
  };
  /**
   * Longest frame interval the smoothing integrates over, s. A longer gap (tab in the background,
   * a debugger pause) counts as this long, so the inputs never jump after it.
   */
  maxFrameIntervalS: number;
}

export const INPUT_TUNING: InputTuning = {
  gamepad: {
    deadZone: 0.05,
    curveExponent: 1.5,
    steeringWheelRateDegPerS: 720,
    switchEpsilon: 0.01,
  },
  keyboard: {
    steerRampTimeS: 0.75,
    steerReturnTimeS: 0.4,
    steeringWheelRateLimitDegPerS: 720,
    fullRangeUpToKmh: 20,
    minRangeFromKmh: 100,
    minRange: 0.25,
    pedalApplyTimeS: 0.5,
    pedalReleaseTimeS: 0.2,
    shiftCap: 0.5,
  },
  mouse: {
    fullLockShareOfHalfWidth: 0.9,
    steeringWheelRateDegPerS: 720,
    switchEpsilon: 0.02,
  },
  maxFrameIntervalS: 0.1,
};

/** Converts a steering wheel rate in degrees per second to normalised steer units per second. */
export function steeringWheelRateToSteerPerS(rateDegPerS: number): number {
  return rateDegPerS / FULL_LOCK_STEERING_WHEEL_DEG;
}
