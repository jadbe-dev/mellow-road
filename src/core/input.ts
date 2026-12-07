import { approach, clamp } from './math';

export type Action =
  | 'camera'
  | 'reset'
  | 'settings'
  | 'shiftUp'
  | 'shiftDown'
  | 'hud'
  | 'limiter'
  // Four-wheel drive: transfer case range, differential lockers
  | 'lowRange'
  | 'lockers'
  // Developer tools (docs/specs/bord-de-piste.md §6): overlay, zone corner, pit lane recording, pit lane copy
  | 'dev'
  | 'devZone'
  | 'devRecord'
  | 'devPitCopy'
  // UI navigation (menus, settings panel)
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'confirm'
  | 'back';

const KEY_ACTIONS: Record<string, Action> = {
  KeyC: 'camera',
  KeyR: 'reset',
  Escape: 'settings',
  KeyE: 'shiftUp',
  KeyQ: 'shiftDown',
  KeyH: 'hud',
  KeyL: 'limiter',
  KeyG: 'lowRange',
  KeyX: 'lockers',
  // The key left of 1 (² on AZERTY keyboards).
  Backquote: 'dev',
  KeyK: 'devZone',
  KeyP: 'devRecord',
  KeyO: 'devPitCopy',
};

/**
 * Standard gamepad layout (Xbox naming): 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB,
 * 6 LT, 7 RT, 8 Back/View, 9 Start/Menu, 10 left stick press, 12–15 D-pad
 * up/down/left/right.
 * Some buttons carry two meanings; the game picks one by context
 * (A = handbrake while driving, confirm in menus; B = reset / back).
 */
const PAD_ACTIONS: [number, Action[]][] = [
  [0, ['confirm']],
  [1, ['reset', 'back']],
  [3, ['camera']],
  [4, ['shiftDown']],
  [5, ['shiftUp']],
  [8, ['hud']],
  [9, ['settings']],
  [10, ['limiter']],
  // D-pad up and down navigate the menus; while driving they work the transfer case and the lockers.
  [12, ['lowRange']],
  [13, ['lockers']],
];

const NAV: Action[] = ['up', 'down', 'left', 'right'];
const STICK_DZ = 0.15;
const REPEAT_DELAY = 0.4;
const REPEAT_EVERY = 0.12;

/** Analog values written by the on-screen touch controls. */
export interface TouchInput {
  active: boolean;
  steer: number;
  throttle: number;
  brake: number;
  handbrake: number;
}

const deadzone = (v: number, dz: number): number => (Math.abs(v) < dz ? 0 : Math.sign(v) * ((Math.abs(v) - dz) / (1 - dz)));

/**
 * Keyboard, gamepad and touch input, merged and smoothed. Digital inputs
 * ramp instead of snapping (steering ramps slower at speed and recentres
 * faster), so the car never sees an all-or-nothing steering input.
 */
export class Input {
  steer = 0;
  throttle = 0;
  brake = 0;
  handbrake = 0;
  readonly touch: TouchInput = { active: false, steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  /** Name of the gamepad currently used, if any. */
  padName: string | null = null;
  /** Called on every user gesture (key, pointer, gamepad button); used to unlock audio. */
  onGesture: (() => void) | null = null;
  onPadChange: ((name: string | null) => void) | null = null;
  private keys = new Set<string>();
  private actions: Action[] = [];
  private padPrev: boolean[] = [];
  private navHeld = [0, 0, 0, 0];
  private padIndex = -1;
  private listeners: (() => void)[] = [];

  constructor() {
    const down = (e: KeyboardEvent) => {
      this.onGesture?.();
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
        if (e.code === 'Escape') this.actions.push('settings');
        return;
      }
      if (!e.repeat && KEY_ACTIONS[e.code]) this.actions.push(KEY_ACTIONS[e.code]);
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
      this.keys.add(e.code);
    };
    const up = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };
    const blur = () => this.keys.clear();
    const pointer = () => this.onGesture?.();
    const connected = () => this.pickPad();
    this.on(window, 'keydown', down as EventListener);
    this.on(window, 'keyup', up as EventListener);
    this.on(window, 'blur', blur);
    this.on(window, 'pointerdown', pointer);
    this.on(window, 'gamepadconnected', connected);
    this.on(window, 'gamepaddisconnected', connected);
  }

  private on(target: EventTarget, type: string, fn: EventListener): void {
    target.addEventListener(type, fn);
    this.listeners.push(() => target.removeEventListener(type, fn));
  }

  private key(...codes: string[]): boolean {
    return codes.some((c) => this.keys.has(c));
  }

  /** Returns and clears the queued one-shot actions. */
  takeActions(): Action[] {
    const a = this.actions;
    this.actions = [];
    return a;
  }

  private static pads(): (Gamepad | null)[] {
    try {
      return typeof navigator !== 'undefined' && navigator.getGamepads ? Array.from(navigator.getGamepads()) : [];
    } catch {
      return [];
    }
  }

  private static busy(p: Gamepad): boolean {
    return p.buttons.some((b) => b.pressed || b.value > 0.2) || p.axes.some((a) => Math.abs(a) > 0.5);
  }

  /**
   * Chooses which pad to read: the one being used right now, else the
   * current one if still there, else the first standard-mapped pad. This
   * skips "ghost" devices that some drivers expose before the real pad.
   */
  private pickPad(pads = Input.pads()): Gamepad | null {
    const live = pads.filter((p): p is Gamepad => !!p && p.connected);
    const pad =
      live.find((p) => Input.busy(p)) ??
      live.find((p) => p.index === this.padIndex) ??
      live.find((p) => p.mapping === 'standard') ??
      live[0] ??
      null;
    const index = pad ? pad.index : -1;
    if (index !== this.padIndex) {
      this.padIndex = index;
      this.padPrev = [];
      this.padName = pad ? pad.id.replace(/\s*\(.*$/, '').trim() || 'Manette' : null;
      this.onPadChange?.(this.padName);
    }
    return pad;
  }

  /**
   * Shakes the gamepad in use for `ms` (dual rumble: `strong` the heavy
   * motor, `weak` the light one, 0 … 1). Does nothing, without error, where
   * the browser or the pad cannot vibrate.
   */
  rumble(strong: number, weak: number, ms: number): void {
    const pad = this.padIndex < 0 ? null : Input.pads()[this.padIndex];
    const act = pad?.vibrationActuator as GamepadHapticActuator | null | undefined;
    if (!act || typeof act.playEffect !== 'function') return;
    try {
      act.playEffect('dual-rumble', { duration: ms, startDelay: 0, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) }).catch(() => {});
    } catch {
      // Not supported by this pad or browser after all.
    }
  }

  update(dt: number, speed: number): void {
    // --- Gamepad ---
    let padSteer = 0;
    let padDigital = 0;
    let padThrottle = 0;
    let padBrake = 0;
    let padHand = 0;
    let padAnalog = false;
    const pad = this.pickPad();
    if (pad) {
      const btn = (i: number) => pad.buttons[i];
      const val = (i: number) => btn(i)?.value ?? 0;
      const pressed = (i: number) => !!btn(i)?.pressed;
      const lx = deadzone(pad.axes[0] ?? 0, STICK_DZ);
      const ry = deadzone(pad.axes[3] ?? 0, 0.25);
      padSteer = Math.sign(lx) * Math.abs(lx) ** 1.4;
      padAnalog = lx !== 0;
      padDigital = (pressed(15) ? 1 : 0) - (pressed(14) ? 1 : 0);
      // Triggers, with the right stick as a fallback (up = throttle, down = brake).
      padThrottle = Math.max(val(7), Math.max(0, -ry));
      padBrake = Math.max(val(6), Math.max(0, ry));
      padHand = pressed(0) || pressed(2) ? 1 : 0;

      let any = false;
      for (const [b, actions] of PAD_ACTIONS) {
        const p = pressed(b);
        if (p && !this.padPrev[b]) {
          this.actions.push(...actions);
          any = true;
        }
        this.padPrev[b] = p;
      }
      // Navigation from D-pad or left stick, with auto-repeat when held.
      const ay = pad.axes[1] ?? 0;
      const ax = pad.axes[0] ?? 0;
      const dirs = [pressed(12) || ay < -0.6, pressed(13) || ay > 0.6, pressed(14) || ax < -0.6, pressed(15) || ax > 0.6];
      for (let d = 0; d < 4; d++) {
        if (!dirs[d]) {
          this.navHeld[d] = 0;
          continue;
        }
        const t = this.navHeld[d];
        if (t === 0 || (t >= REPEAT_DELAY && Math.floor((t - REPEAT_DELAY) / REPEAT_EVERY) !== Math.floor((t - REPEAT_DELAY - dt) / REPEAT_EVERY))) {
          this.actions.push(NAV[d]);
          any = true;
        }
        this.navHeld[d] = t + dt;
      }
      if (any || padThrottle > 0.05 || padBrake > 0.05) this.onGesture?.();
    }

    // --- Keyboard ---
    const kSteer = (this.key('ArrowRight', 'KeyD') ? 1 : 0) - (this.key('ArrowLeft', 'KeyA') ? 1 : 0);
    const kThrottle = this.key('ArrowUp', 'KeyW') ? 1 : 0;
    const kBrake = this.key('ArrowDown', 'KeyS') ? 1 : 0;
    const kHand = this.key('Space') ? 1 : 0;

    if (padAnalog) {
      this.steer += (padSteer - this.steer) * Math.min(1, dt * 20);
    } else if (this.touch.active && this.touch.steer !== 0) {
      this.steer += (this.touch.steer - this.steer) * Math.min(1, dt * 20);
    } else {
      const target = clamp(kSteer + padDigital, -1, 1);
      const returning = target === 0 || Math.sign(target) !== Math.sign(this.steer);
      const rate = returning ? 5 : 3.2 / (1 + speed / 30);
      this.steer = approach(this.steer, target, rate * dt);
    }

    const tThrottle = Math.max(kThrottle, padThrottle, this.touch.throttle);
    const tBrake = Math.max(kBrake, padBrake, this.touch.brake);
    // Analog pedals follow quickly; digital ones ramp.
    const analogPedals = padThrottle > 0 || padBrake > 0;
    const up = analogPedals ? 12 : 4;
    this.throttle = approach(this.throttle, tThrottle, (tThrottle > this.throttle ? up : 8) * dt);
    this.brake = approach(this.brake, tBrake, (tBrake > this.brake ? (analogPedals ? 12 : 5) : 9) * dt);
    this.handbrake = Math.max(kHand, padHand, this.touch.handbrake);
    this.steer = clamp(this.steer, -1, 1);
  }

  dispose(): void {
    for (const l of this.listeners) l();
  }
}
