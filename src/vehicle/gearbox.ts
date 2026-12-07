import type { CarParams } from '../modes/types';

/** Linear interpolation in a [rpm, torque] table; zero outside. */
export function torqueAt(curve: [number, number][], rpm: number): number {
  if (rpm <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [r1, t1] = curve[i];
    if (rpm <= r1) {
      const [r0, t0] = curve[i - 1];
      return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
    }
  }
  return curve[curve.length - 1][1];
}

const RPM_PER_RADS = 60 / (2 * Math.PI);

/**
 * Gearbox with automatic or manual shifting. Gear -1 is reverse, 1..n
 * forward. While a shift is in progress the drive torque is cut.
 */
export class Gearbox {
  gear = 1;
  shiftTimer = 0;
  private reverseHold = 0;
  /**
   * Time left before the automatic gearbox may shift back the other way
   * (prevents hunting). A shift in the same direction as the last one is
   * never held back: upshifts chain on short gears, downshifts chain under
   * braking as long as the lower gear does not over-rev.
   */
  private hold = 0;
  /** True when the last automatic shift was an upshift. */
  private lastAutoUp = false;

  /**
   * Transfer case: 1 in high range, the car's low-range ratio in low range
   * (CarPhysics.setLowRange). It multiplies every gear, reverse included.
   */
  range = 1;

  constructor(private p: CarParams) {}

  get count(): number {
    return this.p.gears.length;
  }

  get ratio(): number {
    if (this.gear > 0) return this.p.gears[this.gear - 1] * this.p.finalDrive * this.range;
    return -this.p.reverseRatio * this.p.finalDrive * this.range;
  }

  get shifting(): boolean {
    return this.shiftTimer > 0;
  }

  /** Engine rpm imposed by the wheel speed in the current gear. */
  wheelRpm(vx: number): number {
    return (Math.abs(vx) / this.p.wheelRadius) * Math.abs(this.ratio) * RPM_PER_RADS;
  }

  rpmInGear(vx: number, gear: number): number {
    const r = (gear > 0 ? this.p.gears[gear - 1] : this.p.reverseRatio) * this.p.finalDrive * this.range;
    return (Math.abs(vx) / this.p.wheelRadius) * r * RPM_PER_RADS;
  }

  private shiftTo(g: number): void {
    if (g === this.gear) return;
    this.gear = g;
    this.shiftTimer = this.p.shiftTime;
  }

  shiftUp(vx: number): void {
    if (this.gear < 0) {
      if (Math.abs(vx) < 2) this.shiftTo(1);
    } else if (this.gear < this.count) this.shiftTo(this.gear + 1);
  }

  shiftDown(vx: number): void {
    if (this.gear > 1) {
      // Refuse a downshift that would over-rev.
      if (this.rpmInGear(vx, this.gear - 1) < this.p.engine.redlineRpm) this.shiftTo(this.gear - 1);
    } else if (this.gear === 1 && Math.abs(vx) < 2) this.shiftTo(-1);
  }

  /**
   * @param vx surface speed of the driven wheels (sets the revs)
   * @param carSpeed actual speed of the car (decides reverse); differs when wheels lock or spin
   */
  update(dt: number, vx: number, throttle: number, brake: number, auto: boolean, carSpeed = vx): void {
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    if (this.hold > 0) this.hold -= dt;
    if (!auto) return;
    const slow = Math.abs(carSpeed) < 0.8;
    // Holding brake while stopped selects reverse; throttle while stopped selects first.
    if (this.gear > 0 && slow && brake > 0.3 && throttle < 0.05) {
      this.reverseHold += dt;
      if (this.reverseHold > 0.35) this.shiftTo(-1);
    } else if (this.gear < 0 && slow && throttle > 0.3 && brake < 0.05) {
      this.reverseHold += dt;
      if (this.reverseHold > 0.2) this.shiftTo(1);
    } else this.reverseHold = 0;
    if (this.gear < 0 || this.shifting) return;
    const rpm = this.wheelRpm(vx);
    const before = this.gear;
    const held = this.hold > 0;
    if (rpm > this.p.upshiftRpm && this.gear < this.count) {
      // Short gears would otherwise sit on the limiter waiting for the hold.
      if (!held || this.lastAutoUp) this.shiftTo(this.gear + 1);
    } else if (this.gear > 1) {
      const down = this.rpmInGear(vx, this.gear - 1);
      // Downshift when low, or kick down under full throttle if it stays in range.
      const kick = throttle > 0.95 && down < this.p.upshiftRpm * 0.75;
      const low = rpm < this.p.downshiftRpm;
      // Under braking the revs fall through several gears: chain those downshifts.
      const chain = low && !this.lastAutoUp && down < this.p.engine.redlineRpm;
      if ((!held && (low || kick)) || chain) this.shiftTo(this.gear - 1);
    }
    if (this.gear !== before) {
      this.lastAutoUp = this.gear > before;
      this.hold = 0.9;
    }
  }
}
