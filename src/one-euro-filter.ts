/**
 * One Euro Filter 1D/2D/3D tuned for smooth motor rehabilitation tracking.
 * Reference: Casiez, Roussel & Vogel (2012), CHI '12.
 * Default clinical tuning: minCutoff = 0.85, beta = 1.6, dCutoff = 1.0.
 */

export interface OneEuroOptions {
  /** Minimum cutoff frequency in Hz (lower = smoother at rest). */
  minCutoff?: number;
  /** Speed coefficient (higher = less lag during deliberate movement). */
  beta?: number;
  /** Cutoff frequency for the derivative low-pass filter. */
  dCutoff?: number;
  /** Optional scale multiplier applied to speed calculation (useful for meter-space worldLandmarks). */
  velocityScale?: number;
}

export interface Point2D {
  x: number;
  y: number;
  z?: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export const DEFAULT_ONE_EURO_OPTIONS: Required<OneEuroOptions> = {
  minCutoff: 0.85,
  beta: 1.6,
  dCutoff: 1.0,
  velocityScale: 1.0,
};

function smoothingFactor(te: number, cutoff: number): number {
  const r = 2 * Math.PI * cutoff * te;
  return r / (r + 1);
}

function exponentialSmoothing(alpha: number, x: number, xPrev: number): number {
  return alpha * x + (1 - alpha) * xPrev;
}

export class OneEuroFilter1D {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private readonly velocityScale: number;

  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrevSec: number | null = null;

  constructor(options: OneEuroOptions = {}) {
    this.minCutoff = options.minCutoff ?? DEFAULT_ONE_EURO_OPTIONS.minCutoff;
    this.beta = options.beta ?? DEFAULT_ONE_EURO_OPTIONS.beta;
    this.dCutoff = options.dCutoff ?? DEFAULT_ONE_EURO_OPTIONS.dCutoff;
    this.velocityScale = options.velocityScale ?? DEFAULT_ONE_EURO_OPTIONS.velocityScale;
  }

  public reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrevSec = null;
  }

  public filter(value: number, timestampSec: number): number {
    if (!Number.isFinite(value)) {
      return this.xPrev ?? 0;
    }

    if (this.xPrev === null || this.tPrevSec === null) {
      this.xPrev = value;
      this.dxPrev = 0;
      this.tPrevSec = timestampSec;
      return value;
    }

    const te = timestampSec - this.tPrevSec;
    if (te <= 0) {
      return this.xPrev;
    }

    // Re-seed filter after a long tracking gap to prevent slow ghost jumps.
    if (te > 1.0) {
      this.xPrev = value;
      this.dxPrev = 0;
      this.tPrevSec = timestampSec;
      return value;
    }

    const aD = smoothingFactor(te, this.dCutoff);
    const dx = (value - this.xPrev) / te;
    const dxHat = exponentialSmoothing(aD, dx, this.dxPrev);

    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat * this.velocityScale);
    const a = smoothingFactor(te, cutoff);
    const xHat = exponentialSmoothing(a, value, this.xPrev);

    this.xPrev = xHat;
    this.dxPrev = dxHat;
    this.tPrevSec = timestampSec;

    return xHat;
  }
}

export class OneEuroFilter2D {
  private readonly fx: OneEuroFilter1D;
  private readonly fy: OneEuroFilter1D;
  private readonly fz: OneEuroFilter1D;

  constructor(options: OneEuroOptions = {}) {
    this.fx = new OneEuroFilter1D(options);
    this.fy = new OneEuroFilter1D(options);
    this.fz = new OneEuroFilter1D(options);
  }

  public reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }

  public filter(point: Point2D, timestampSec: number): Point2D {
    const out: Point2D = {
      x: this.fx.filter(point.x, timestampSec),
      y: this.fy.filter(point.y, timestampSec),
    };
    if (typeof point.z === 'number') {
      out.z = this.fz.filter(point.z, timestampSec);
    }
    return out;
  }
}

export class OneEuroFilter3D {
  private readonly fx: OneEuroFilter1D;
  private readonly fy: OneEuroFilter1D;
  private readonly fz: OneEuroFilter1D;

  constructor(options: OneEuroOptions = {}) {
    this.fx = new OneEuroFilter1D(options);
    this.fy = new OneEuroFilter1D(options);
    this.fz = new OneEuroFilter1D(options);
  }

  public reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }

  public filter(point: Point3D, timestampSec: number): Point3D {
    return {
      x: this.fx.filter(point.x, timestampSec),
      y: this.fy.filter(point.y, timestampSec),
      z: this.fz.filter(point.z, timestampSec),
    };
  }
}

/**
 * Coordinates filtering of 21 2D normalized landmarks and 21 3D world landmarks.
 * World landmarks are in meters (~0.09 m hand size vs ~0.30 in normalized 2D),
 * so a velocityScale of 3.2 preserves identical clinical smoothness and responsiveness.
 */
export class HandLandmarksFilter {
  private readonly filters2D: OneEuroFilter2D[];
  private readonly filters3D: OneEuroFilter3D[];

  constructor(options: OneEuroOptions = {}) {
    this.filters2D = Array.from({ length: 21 }, () => new OneEuroFilter2D(options));
    this.filters3D = Array.from(
      { length: 21 },
      () =>
        new OneEuroFilter3D({
          ...options,
          velocityScale: (options.velocityScale ?? 1.0) * 3.2,
        }),
    );
  }

  public reset(): void {
    for (const f of this.filters2D) f.reset();
    for (const f of this.filters3D) f.reset();
  }

  public filter2D(landmarks: readonly Point2D[], timestampSec: number): Point3D[] {
    return landmarks.map((lm, idx) => {
      const f = this.filters2D[idx];
      if (!f) {
        return { x: lm.x, y: lm.y, z: lm.z ?? 0 };
      }
      const p = f.filter(lm, timestampSec);
      return { x: p.x, y: p.y, z: p.z ?? 0 };
    });
  }

  public filter3D(worldLandmarks: readonly Point3D[], timestampSec: number): Point3D[] {
    return worldLandmarks.map((lm, idx) => {
      const f = this.filters3D[idx];
      return f ? f.filter(lm, timestampSec) : { x: lm.x, y: lm.y, z: lm.z };
    });
  }
}
