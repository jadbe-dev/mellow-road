import { formatDelta, formatLap, formatSector, type LapTimer } from '../world/lapTimer';
import type { SectorCell } from '../world/lapTiming';

export interface HudData {
  speedKmh: number;
  gear: number;
  mode: string;
  manual: boolean;
  driftAngle: number | null;
  driftScore: number | null;
  nearMisses: number | null;
  distanceKm: number | null;
  lost: boolean;
  /** Circuit name, or null on the endless road. */
  track: string | null;
  lap: LapTimer | null;
  /** Sector cells of the lap (null off circuits). */
  sectors: SectorCell[] | null;
  /** Live gap to the reference lap (s), null without one. */
  delta: number | null;
  /** Pit lane status line (limiter on, speed limit), or null. */
  pit: string | null;
  /** Four-wheel drive status line (range, lockers), or null. */
  drivetrain: string | null;
}

/** Minimal HUD: speed and mode, everything else small and optional. */
export class Hud {
  readonly el: HTMLDivElement;
  private speed: HTMLSpanElement;
  private meta: HTMLDivElement;
  private extra: HTMLDivElement;
  private timing: HTMLDivElement;
  private hint: HTMLDivElement;
  private hintTimer = 0;
  private lastNear = 0;
  hidden = false;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'hud';
    this.el.innerHTML = `<div><span class="speed">0</span><span class="unit">km/h</span></div><div class="meta"></div><div class="timing"></div><div class="extra"></div>`;
    this.speed = this.el.querySelector('.speed') as HTMLSpanElement;
    this.meta = this.el.querySelector('.meta') as HTMLDivElement;
    this.extra = this.el.querySelector('.extra') as HTMLDivElement;
    this.timing = this.el.querySelector('.timing') as HTMLDivElement;
    this.hint = document.createElement('div');
    this.hint.className = 'hint';
    this.hint.style.opacity = '0';
    parent.appendChild(this.el);
    parent.appendChild(this.hint);
  }

  setVisible(v: boolean): void {
    this.el.style.opacity = v && !this.hidden ? '1' : '0';
    if (!v) this.hint.style.opacity = '0';
  }

  toggle(): void {
    this.hidden = !this.hidden;
    this.el.style.opacity = this.hidden ? '0' : '1';
  }

  showHint(text: string, seconds: number): void {
    this.hint.textContent = text;
    this.hint.style.opacity = '1';
    this.hintTimer = seconds;
  }

  update(dt: number, d: HudData): void {
    this.speed.textContent = String(Math.round(d.speedKmh));
    const gear = d.gear < 0 ? 'R' : String(d.gear);
    this.meta.textContent = `${d.mode.toUpperCase()}${d.track ? ' · ' + d.track.toUpperCase() : ''} · ${d.manual ? 'M' : 'A'}${gear}`;
    const timing = d.sectors ? timingHtml(d.sectors, d.delta) : '';
    if (timing !== this.timing.innerHTML) this.timing.innerHTML = timing;
    const lines: string[] = [];
    const lap = d.lap;
    if (lap) {
      if (lap.current === null) lines.push('out lap');
      else lines.push(`<span class="lap${lap.valid ? '' : ' void'}">lap ${lap.laps + 1} · ${formatLap(lap.current).slice(0, -2)}</span>`);
      if (lap.last !== null) lines.push(`<span class="lap${lap.lastValid ? '' : ' void'}">last ${formatLap(lap.last)}${lap.lastValid ? '' : ' (invalid)'}</span>`);
      if (lap.best !== null) lines.push(`<span class="lap">best ${formatLap(lap.best)}</span>`);
    }
    if (d.pit) lines.push(`<span class="pit">${d.pit}</span>`);
    if (d.drivetrain) lines.push(d.drivetrain);
    if (d.driftAngle !== null && Math.abs(d.driftAngle) > 4) lines.push(`<span class="drift-angle">angle ${Math.round(Math.abs(d.driftAngle))}°</span>`);
    if (d.driftScore !== null) lines.push(`drift ${Math.round(d.driftScore).toLocaleString('en-US')}`);
    if (d.nearMisses !== null) {
      const pulse = d.nearMisses > this.lastNear ? ' class="pulse"' : '';
      lines.push(`<span${pulse}>near misses ${d.nearMisses}</span>`);
    }
    if (d.distanceKm !== null) lines.push(`${d.distanceKm.toFixed(1)} km`);
    const html = lines.join('<br/>');
    if (html !== this.extra.innerHTML || d.nearMisses !== this.lastNear) this.extra.innerHTML = html;
    if (d.nearMisses !== null) this.lastNear = d.nearMisses;

    if (this.hintTimer > 0) {
      this.hintTimer -= dt;
      if (this.hintTimer <= 0) this.hint.style.opacity = '0';
    } else if (d.lost) {
      this.hint.textContent = 'Press R to ease back onto the road';
      this.hint.style.opacity = '1';
    } else this.hint.style.opacity = '0';
  }
}

/** Sector cells coloured as on an F1 timing screen, then the live delta. */
function timingHtml(sectors: SectorCell[], delta: number | null): string {
  const cells = sectors.map((c, i) => `<span class="sector${c.color ? ' ' + c.color : ''}">${c.time === null ? `S${i + 1}` : formatSector(c.time)}</span>`);
  if (delta !== null) {
    const ms = Math.round(delta * 1000);
    cells.push(`<span class="delta${ms < 0 ? ' ahead' : ms > 0 ? ' behind' : ''}">${formatDelta(delta)}</span>`);
  }
  return cells.join('');
}
