import * as THREE from 'three';
import { AudioEngine } from './core/audio';
import { Input } from './core/input';
import { Loop } from './core/loop';
import { clamp, G, KMH, wrapAngle } from './core/math';
import { PadRumble, RUMBLE_MS } from './core/padRumble';
import { tyreWearScale, type RaceRules } from './core/raceRules';
import { loadBestLap, loadGhost, loadRaceRules, loadSectorBests, loadSettings, QUALITY_PRESETS, saveBestLap, saveGhost, saveRaceRules, saveSectorBests, saveSettings, type Settings } from './core/settings';
import { MODES, startCompound } from './modes';
import type { ModeConfig, ModeId } from './modes/types';
import { Traffic } from './traffic/traffic';
import { GamepadNav } from './ui/gamepadNav';
import { Hud } from './ui/hud';
import { Minimap } from './ui/minimap';
import { Menu, type RaceChoice } from './ui/menu';
import { SettingsPanel } from './ui/settingsPanel';
import { TouchControls } from './ui/touch';
import { DevPanel } from './ui/devPanel';
import { TyreWidget } from './ui/tyreWidget';
import { createCarMaterials, type CarMaterials } from './vehicle/carModel';
import type { Assists, Controls } from './vehicle/carPhysics';
import { ChaseCamera } from './vehicle/chaseCamera';
import { GhostCar } from './vehicle/ghostCar';
import { SkidMarks, Smoke } from './vehicle/effects';
import { Player } from './vehicle/player';
import { TyreSet, TYRE_COMPOUNDS } from './vehicle/tyreWear';
import { raceHour } from './world/circuit';
import { CIRCUITS, type CircuitData } from './world/circuitData';
import { parseGhost, serializeGhost, type GhostPose } from './world/ghost';
import { formatLap } from './world/lapTimer';
import { LapTiming } from './world/lapTiming';
import { groundAt, pitLaneEntry, PitRecorder, pitSummary, zoneLine, type Mark } from './world/devProbe';
import { limiterThrottle, offTrack, watchPit } from './world/pitLane';
import { computeRacingLine, RacingLineView, type RacingLine } from './world/racingLine';
import { Rain } from './world/rain';
import { sectorBounds } from './world/sectors';
import { Sky } from './world/sky';
import { World } from './world/world';

type State = 'menu' | 'drive' | 'paused';

interface Session {
  mode: ModeConfig;
  world: World;
  player: Player;
  traffic: Traffic | null;
  skids: SkidMarks;
  smoke: Smoke;
  driftScore: number;
  circuit: CircuitData | null;
  /** Lap and sector times, delta and recording of the lap (circuits only). */
  timing: LapTiming | null;
  /** Translucent car replaying the reference lap (circuits only). */
  ghost: GhostCar | null;
  /** Pose of the car handed to the lap recording every step. */
  pose: GhostPose;
  /** Ideal line for this circuit and car (null on the endless road). */
  line: RacingLine | null;
  /** Arc length and offset at the previous step (lap timing, pit lane lines). */
  prevS: number;
  prevU: number;
  /** Last crossing of the line written to the tyres' history (lap index). */
  lastLine: number;
}
const IDLE: Controls = { steer: 0, throttle: 0, brake: 0, handbrake: 1 };

export class Game {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private cam: ChaseCamera;
  private sky: Sky;
  private rain = new Rain();
  private headlight = new THREE.SpotLight(0xfff1d6, 0, 140, 0.55, 0.6, 1.2);
  /**
   * Floodlighting of a circuit at night (like the night races' projectors): a
   * warm fill over the whole scene, off on the endless road.
   */
  private flood = new THREE.HemisphereLight(0xfff1dc, 0x6e6a62, 0);
  private lineView = new RacingLineView();
  private input = new Input();
  private audio = new AudioEngine();
  /** The gamepad's rumble, from the player's car. */
  private rumble = new PadRumble();
  private settings: Settings;
  /** Rules of the race this player hosts (solo: chosen in the menu). */
  private rules: RaceRules;
  private storageOk = true;
  private menu: Menu;
  private hud: Hud;
  private minimap: Minimap;
  private tyreWidget: TyreWidget;
  private panel: SettingsPanel;
  private touch: TouchControls | null = null;
  /** Developer overlay and tools (docs/specs/bord-de-piste.md §6). */
  private dev: DevPanel;
  private devMark: Mark | null = null;
  private recorder: PitRecorder | null = null;
  private menuNav: GamepadNav;
  private panelNav: GamepadNav;
  private carMats: CarMaterials = createCarMaterials();
  private s: Session | null = null;
  private state: State = 'menu';
  private hour: number;
  private loop: Loop;
  private impactCooldown = 0;
  private controls: Controls = { ...IDLE };
  private focus = new THREE.Vector3();
  private fps = 60;
  private fogTint = new THREE.Color();

  constructor(private container: HTMLElement) {
    this.settings = loadSettings();
    this.rules = loadRaceRules();
    this.hour = this.settings.hour;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Neutral keeps hues and only rolls off highlights, so the sun can be bright without washing out.
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);
    this.cam = new ChaseCamera(window.innerWidth / window.innerHeight);
    this.cam.view = this.settings.view;
    this.sky = new Sky(this.scene);
    this.scene.add(this.rain.group);
    this.scene.add(this.flood, this.lineView.mesh);
    this.headlight.position.set(0, 0.9, 1.8);
    this.headlight.target.position.set(0, -0.4, 25);

    const ui = document.body;
    this.menu = new Menu(ui, this.settings.seed, this.settings.track, this.settings.lastMode, { compound: this.settings.compound, rules: this.rules }, (mode, seed, track, race) =>
      this.start(mode, seed, track, race),
    );
    this.hud = new Hud(ui);
    this.minimap = new Minimap(ui);
    this.tyreWidget = new TyreWidget(ui);
    this.dev = new DevPanel(ui);
    this.panel = new SettingsPanel(ui, this.settings, {
      onChange: (k, v) => this.change(k, v),
      onSeed: (seed) => {
        this.change('seed', seed);
        if (this.s) this.start(this.s.mode.id, seed, this.settings.track);
      },
      onResume: () => this.togglePanel(false),
      onMenu: () => this.toMenu(),
    });
    if (TouchControls.supported()) {
      this.touch = new TouchControls(ui, this.input.touch);
      this.touch.setVisible(false);
    }
    this.menuNav = new GamepadNav(this.menu.el);
    this.panelNav = new GamepadNav(this.panel.el);
    // Browsers only start audio after a user gesture; retry on each one until it runs.
    this.input.onGesture = () => {
      if (this.audio.ready && !this.audio.suspended) return;
      const first = !this.audio.ready;
      this.audio.init();
      if (first) {
        this.audio.setVolume(this.settings.volume);
        this.audio.setMusic(this.settings.music);
      }
    };
    this.input.onPadChange = (name) => {
      this.menu.setPad(name);
      if (this.state !== 'menu') this.hud.showHint(name ? `Gamepad connected: ${name}` : 'Gamepad disconnected', 3);
    };

    this.applyQuality();
    window.addEventListener('resize', () => this.resize());
    new ResizeObserver(() => this.resize()).observe(container);
    document.addEventListener('visibilitychange', () => (document.hidden ? this.audio.suspend() : this.audio.resume()));
    this.resize();

    this.load(this.settings.lastMode, this.settings.seed, this.settings.track);
    this.hud.setVisible(false);
    this.loop = new Loop(120, (dt) => this.step(dt), (a, dt) => this.frame(a, dt));
    this.loop.start();
    (window as unknown as { __game: Game }).__game = this;
  }

  // ---------------------------------------------------------------- session

  private load(modeId: ModeId, seed: string, track: string): void {
    this.unload();
    const mode = MODES[modeId];
    const q = QUALITY_PRESETS[this.settings.quality];
    const circuit = CIRCUITS.find((c) => c.id === track) ?? null;
    const world = new World(mode, seed, { viewDist: q.viewDist, tileRes: q.tileRes, treeScale: q.treeScale, shadows: q.shadows }, circuit);
    const tyres = new TyreSet(TYRE_COMPOUNDS[startCompound(mode, this.settings.compound)], tyreWearScale(this.rules));
    const player = new Player(mode, this.carMats, tyres);
    player.place(world, world.spawnS, circuit ? 0 : mode.startLane, 0);
    world.warmup(player.phys.x, player.phys.z, world.spawnS);
    const skids = new SkidMarks();
    const smoke = new Smoke();
    smoke.setScale(this.renderer.domElement.height);
    let traffic: Traffic | null = null;
    if (mode.traffic && !circuit) {
      traffic = new Traffic(world.road, mode.traffic, this.carMats, world.seed);
      traffic.setLayout(world.highway?.layout ?? null);
      traffic.density = this.settings.traffic;
      traffic.populate(world.spawnS);
      this.scene.add(traffic.group);
    }
    this.scene.add(world.group, player.visual.root, skids.mesh, smoke.points);
    player.visual.root.add(this.headlight, this.headlight.target);
    const L = world.road.lapLength;
    const timing = circuit
      ? new LapTiming(L, sectorBounds(circuit.id, L), {
          best: loadBestLap(circuit.id, mode.id),
          sectors: loadSectorBests(circuit.id, mode.id),
          ghost: parseGhost(loadGhost(circuit.id, mode.id)),
        })
      : null;
    const ghost = circuit ? new GhostCar(player.visual.kind, mode.car.color) : null;
    if (ghost) this.scene.add(ghost.visual.root);
    const line = circuit ? computeRacingLine(world.road, mode.car) : null;
    const pose: GhostPose = { x: 0, y: 0, z: 0, heading: 0, steer: 0, roll: 0, pitch: 0, groundRoll: 0, groundPitch: 0 };
    this.s = { mode, world, player, traffic, skids, smoke, driftScore: 0, circuit, timing, ghost, pose, prevS: world.spawnS, prevU: 0, line, lastLine: Math.floor(world.spawnS / L) };
    this.devMark = null;
    this.recorder = null;
    this.cam.snap();
    player.render(1);
  }

  private unload(): void {
    const s = this.s;
    if (!s) return;
    this.scene.remove(s.world.group, s.player.visual.root, s.skids.mesh, s.smoke.points);
    s.player.visual.root.remove(this.headlight, this.headlight.target);
    if (s.traffic) {
      this.scene.remove(s.traffic.group);
      s.traffic.dispose();
    }
    if (s.ghost) {
      this.scene.remove(s.ghost.visual.root);
      s.ghost.dispose();
    }
    s.world.dispose();
    s.player.dispose();
    s.skids.dispose();
    s.smoke.dispose();
    this.s = null;
  }

  private start(modeId: ModeId, seed: string, track: string, race?: RaceChoice): void {
    this.settings.lastMode = modeId;
    this.settings.seed = seed;
    this.settings.track = track;
    if (race) {
      this.settings.compound = race.compound;
      this.rules = race.rules;
      saveRaceRules(this.rules);
    }
    this.persist();
    this.load(modeId, seed, track);
    const s = this.s!;
    // With the slow day cycle, a circuit starts at the time its Grand Prix does; a fixed hour is kept.
    if (s.circuit && this.settings.timeMode === 'cycle') this.hour = raceHour(s.circuit.id);
    s.player.place(s.world, s.world.spawnS, s.circuit ? 0 : s.mode.startLane, s.mode.startSpeedKmh / KMH);
    s.player.phys.gearbox.gear = Math.min(3, s.mode.car.gears.length);
    this.state = 'drive';
    this.menu.hide();
    this.panel.close();
    this.hud.setVisible(true);
    this.touch?.setVisible(true);
    this.audio.init();
    this.audio.resetEvents();
    if (s.circuit) {
      const pit = s.world.pitStatus;
      const none = pit && pit.state !== 'active' ? ' · Pit lane unavailable on this circuit' : '';
      this.hud.showHint(`${s.circuit.name} · out lap, the timer starts at the line${none}`, 6);
      return;
    }
    this.hud.showHint(
      this.input.padName
        ? 'Start: settings · Y: camera · B: back to the road · Back: hide HUD'
        : 'Esc: settings · C: camera · R: back to the road · H: hide HUD',
      7,
    );
  }

  private toMenu(): void {
    this.panel.close();
    this.state = 'menu';
    this.hud.setVisible(false);
    this.touch?.setVisible(false);
    this.menu.show(this.settings.seed);
    this.menuNav.reset();
  }

  private togglePanel(open = !this.panel.isOpen): void {
    if (this.state === 'menu') return;
    if (open) {
      this.panel.sync(this.settings);
      this.panel.open();
      this.panelNav.reset();
      this.state = 'paused';
    } else {
      this.panel.close();
      this.state = 'drive';
    }
  }

  // --------------------------------------------------------------- settings

  private persist(): void {
    this.storageOk = saveSettings(this.settings);
    this.panel?.setStorageOk(this.storageOk);
  }

  private change<K extends keyof Settings>(key: K, value: Settings[K]): void {
    this.settings[key] = value;
    this.persist();
    switch (key) {
      case 'hour':
        this.hour = value as number;
        break;
      case 'quality':
        this.applyQuality();
        break;
      case 'view':
        this.cam.view = value as Settings['view'];
        break;
      case 'traffic':
        if (this.s?.traffic) this.s.traffic.density = value as number;
        break;
      case 'volume':
        this.audio.setVolume(value as number);
        break;
      case 'music':
        this.audio.setMusic(value as boolean);
        break;
    }
  }

  private applyQuality(): void {
    const q = QUALITY_PRESETS[this.settings.quality];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    this.renderer.shadowMap.enabled = q.shadows;
    const sun = this.sky.sun;
    sun.castShadow = q.shadows;
    if (q.shadows) {
      sun.shadow.mapSize.set(q.shadowSize, q.shadowSize);
      sun.shadow.map?.dispose();
      sun.shadow.map = null as unknown as THREE.WebGLRenderTarget;
      const c = sun.shadow.camera;
      c.left = -45;
      c.right = 45;
      c.top = 45;
      c.bottom = -45;
      c.near = 10;
      c.far = 400;
      c.updateProjectionMatrix();
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = 0.04;
    }
    this.cam.camera.far = q.viewDist * 1.6;
    this.cam.camera.updateProjectionMatrix();
    if (this.s) this.s.world.rebuild({ viewDist: q.viewDist, tileRes: q.tileRes, treeScale: q.treeScale, shadows: q.shadows });
    this.resize();
  }

  private resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.cam.camera.aspect = w / h;
    this.cam.camera.updateProjectionMatrix();
    this.s?.smoke.setScale(this.renderer.domElement.height);
  }

  // ------------------------------------------------------------- simulation

  private step(dt: number): void {
    const s = this.s;
    if (!s || this.state === 'paused') return;
    const ph = s.player.phys;
    const c = this.controls;
    if (this.state === 'drive' && this.autopilot) this.autopilotStep(c);
    else if (this.state === 'drive' && this.testControls) Object.assign(c, this.testControls);
    else if (this.state === 'drive') {
      c.steer = this.input.steer;
      c.throttle = this.input.throttle;
      c.brake = this.input.brake;
      c.handbrake = this.input.handbrake;
    } else Object.assign(c, IDLE);
    // The pit limiter holds the car at the lane's speed limit.
    const pit = s.world.pitLane;
    if (pit && s.player.limiter) c.throttle = limiterThrottle(c.throttle, ph.vx, pit.limitKmh);
    const assists: Assists = {
      abs: this.settings.abs,
      autoGear: this.settings.autoGear,
      help: clamp(this.settings.assist * s.mode.assistScale, 0, 1),
    };
    const wet = this.settings.weather === 'rain' ? 0.85 : 1;
    const wall = s.player.step(dt, c, assists, s.world, wet);
    s.player.setBrakeLight(c.brake > 0.1 && ph.vx > 0.5);
    if (s.timing && this.state === 'drive') this.lapStep(s, dt);

    this.impactCooldown -= dt;
    let impact = wall;
    if (s.traffic) {
      s.traffic.update(dt, s.player);
      for (const im of s.traffic.impacts) if (im.withPlayer) impact = Math.max(impact, im.impulse);
    }
    if (impact > 600 && this.impactCooldown <= 0) {
      const k = clamp(impact / (ph.p.mass * 8), 0.1, 1);
      this.cam.kick(0.15 + k * 0.4);
      this.audio.thud(k);
      this.rumble.hit(k);
      this.impactCooldown = 0.25;
    }

    // Drift score: angle × speed × time while sliding.
    const beta = Math.abs(ph.slipAngle) * (180 / Math.PI);
    if (s.mode.id === 'drift' && beta > 10 && ph.speed > 8 && !s.player.recover) s.driftScore += beta * ph.speed * dt * 0.1;

    // Tyre marks and smoke.
    const hx = Math.sin(ph.heading);
    const hz = Math.cos(ph.heading);
    const smokeK = s.mode.id === 'drift' ? 1 : 0.4;
    for (let k = 0; k < 4; k++) {
      const w = ph.wheels[k];
      const intensity = s.player.recover ? 0 : clamp((w.slide - 0.08) * 1.6, 0, 1);
      s.skids.add(k, w.wx, s.player.y, w.wz, hx, hz, intensity, s.mode.car.style === 'f1' ? 0.36 : 0.22);
      if (w.slide > 0.3 && ph.speed > 4 && Math.random() < 0.35 * smokeK) s.smoke.emit(w.wx, s.player.y, w.wz, ph.velX, ph.velZ, w.slide);
    }
  }

  private lapStep(s: Session, dt: number): void {
    const timing = s.timing!;
    const lap = timing.timer;
    const pr = s.player.proj;
    if (s.player.recover) {
      timing.invalidate();
      s.prevU = pr.u;
      return;
    }
    // Leaving the paved area (track, kerbs and run-off) voids the lap; the pit lane does not.
    const pit = s.world.pitLane;
    const ph = s.player.phys;
    if (offTrack(s.world.road, pit, pr.u, ph.x, ph.z)) timing.invalidate();
    if (pit) {
      // Its white lines may not be crossed, its speed limit not passed.
      const ev = watchPit(pit, s.player.pit, s.prevS, s.prevU, pr.s, pr.u, ph.x, ph.z, ph.vx);
      if (ev.crossed) {
        timing.invalidate();
        this.hud.showHint(`Pit ${ev.crossed} line crossed · lap invalid`, 3);
      }
      if (ev.speeding) {
        timing.invalidate();
        this.hud.showHint(`Speeding in the pit lane (${pit.limitKmh} km/h) · lap invalid`, 3);
      }
    }
    s.prevU = pr.u;
    const p = s.pose;
    p.x = ph.x;
    p.y = s.player.y;
    p.z = ph.z;
    p.heading = ph.heading;
    p.steer = ph.steer;
    p.roll = ph.roll;
    p.pitch = ph.pitch;
    p.groundRoll = Math.atan(s.world.road.bank(pr.s));
    p.groundPitch = -Math.atan(ph.slope);
    const ev = timing.step(dt, s.prevS, pr.s, p, s.player.inPitLane);
    s.prevS = pr.s;
    // Each crossing of the line (out lap included) closes a lap of the tyres' stint history.
    const line = Math.floor(pr.s / s.world.road.lapLength);
    if (line > s.lastLine) {
      s.lastLine = line;
      s.player.tyres.recordLap();
    }
    const id = s.circuit!.id;
    if (ev.sectorRecord) saveSectorBests(id, s.mode.id, timing.records.best);
    if (ev.reference) saveGhost(id, s.mode.id, serializeGhost(timing.reference!));
    if (ev.lap === 'best') {
      saveBestLap(id, s.mode.id, lap.best!);
      this.hud.showHint(`New best lap: ${formatLap(lap.best!)}`, 4);
    } else if (ev.lap === 'lap') this.hud.showHint(`Lap ${lap.laps}: ${formatLap(lap.last!)}${lap.lastValid ? '' : ' (invalid)'}`, 3);
  }

  // ---------------------------------------------------------------- render

  private frame(alpha: number, dt: number): void {
    const s = this.s;
    if (!s) return;
    if (dt > 0) this.fps += (1 / dt - this.fps) * 0.05;
    // Input is read every frame, even while paused, so the pad can drive the menus.
    this.input.update(Math.min(dt, 0.05), s.player.phys.speed);
    for (const a of this.input.takeActions()) {
      if (this.state === 'menu') {
        this.menuNav.handle(a === 'settings' ? 'confirm' : a);
        continue;
      }
      if (this.panel.isOpen) {
        if (a === 'settings' || a === 'back') this.togglePanel(false);
        else this.panelNav.handle(a);
        continue;
      }
      if (a === 'settings') this.togglePanel(true);
      if (this.state !== 'drive') continue;
      if (a === 'camera') this.change('view', this.cam.view === 'chase' ? 'cockpit' : 'chase');
      if (a === 'reset') s.player.startRecover(s.world);
      if (a === 'hud') this.hud.toggle();
      if (a === 'shiftUp' && !this.settings.autoGear) s.player.phys.gearbox.shiftUp(s.player.phys.vx);
      if (a === 'shiftDown' && !this.settings.autoGear) s.player.phys.gearbox.shiftDown(s.player.phys.vx);
      if (a === 'limiter') this.toggleLimiter(s);
      if (a === 'lowRange') this.toggleLowRange(s);
      if (a === 'lockers' && s.player.phys.cycleLockers()) this.hud.showHint(s.player.phys.drivetrainLabel() ?? '', 1.5);
      if (a === 'dev' || (this.dev.visible && a.startsWith('dev'))) this.devAction(s, a);
    }
    if (this.recorder && this.state === 'drive') this.recorder.add(s.player.phys.x, s.player.phys.z);
    this.dev.update(dt, () => this.devLines(s));

    const ph = s.player.phys;
    const pr = s.player.proj;
    s.world.update(ph.x, ph.z, pr.s, 1);
    s.player.render(this.state === 'paused' ? 1 : alpha);
    s.traffic?.render(this.state === 'paused' ? 1 : alpha);
    if (s.ghost && s.timing) {
      // In phase with the lap in progress, at the same render interpolation as the player's car.
      const t = s.timing.timer.current;
      const shown = this.state !== 'menu' && this.settings.showGhost;
      const viewer = this.cam.view === 'cockpit' ? s.player.visual.root.position : null;
      s.ghost.update(shown ? s.timing.reference : null, t === null ? null : t - (this.state === 'paused' ? 0 : (1 - alpha) * this.loop.dt), viewer);
    }
    s.smoke.update(this.state === 'paused' ? 0 : dt);

    if (this.settings.timeMode === 'cycle' && this.state !== 'paused') this.hour = (this.hour + dt / 120) % 24; // 1 game hour = 2 real minutes
    const root = s.player.visual.root;
    this.focus.copy(root.position);
    this.sky.update(this.hour, QUALITY_PRESETS[this.settings.quality].viewDist, this.settings.fog, this.settings.weather, this.cam.camera, this.focus, dt);
    s.world.setNight(this.sky.night);
    // An F1 has no headlights (only its red rear light): it relies on the floodlights.
    this.headlight.intensity = s.mode.car.style === 'f1' ? 0 : this.sky.night * 650;
    this.flood.intensity = s.circuit ? this.sky.night * 1.5 : 0;
    this.lineView.update(s.world.road, s.line, this.state === 'menu' ? 'off' : this.settings.racingLine, s.player.proj.s, Math.max(0, ph.vx));
    this.fogTint.copy(this.sky.fog.color).lerp(new THREE.Color(0xe6e2dc), 0.6);
    s.smoke.setColor(this.fogTint);

    // In cockpit view road cars hide their body (bonnet cam); the F1 keeps its open-wheel view.
    const hideBody = this.cam.view === 'cockpit' && this.state !== 'menu' && s.mode.car.style !== 'f1';
    s.player.visual.bodyMesh.visible = !hideBody;
    if (s.player.visual.lights) s.player.visual.lights.visible = !hideBody;
    for (const w of s.player.visual.wheels) w.steer.visible = !hideBody;

    const terrain = s.world.terrain;
    this.cam.update(
      dt,
      {
        x: root.position.x,
        y: root.position.y,
        z: root.position.z,
        heading: root.rotation.y,
        velX: ph.velX,
        velZ: ph.velZ,
        speed: ph.speed,
        forwardSpeed: ph.vx,
        body: s.player.visual.body,
      },
      s.mode,
      (x, z) => terrain.heightAt(x, z),
      this.state === 'menu',
    );
    // No rain falls inside a tunnel.
    this.rain.update(dt, this.cam.camera.position, this.cam.velocity, this.settings.weather === 'rain' && !s.world.covered(pr.s));

    const slide = Math.max(...ph.wheels.map((w) => w.slide));
    this.audio.update(dt, {
      rpm: ph.rpm,
      throttle: ph.throttleOut,
      speed: ph.speed,
      slide,
      gear: ph.gearbox.gear,
      shifting: ph.gearbox.shifting,
      redlineRpm: s.mode.car.engine.redlineRpm,
      sound: s.mode.car.engine.sound,
      bank: s.mode.id,
      active: this.state === 'drive',
      roll: { speed: ph.speed, wheels: s.player.roll, plank: s.player.plank },
    });
    // The gamepad shakes with the player's car only, while driving.
    if (this.state === 'drive' && this.settings.padRumble) {
      const cmd = this.rumble.update(dt, this.audio.rolling);
      if (cmd) this.input.rumble(cmd.strong, cmd.weak, RUMBLE_MS);
    } else if (this.rumble.stop()) this.input.rumble(0, 0, RUMBLE_MS);

    if (this.state !== 'menu') {
      this.hud.update(dt, {
        speedKmh: Math.abs(ph.vx) * KMH,
        gear: ph.gearbox.gear,
        mode: s.mode.label,
        manual: !this.settings.autoGear,
        driftAngle: s.mode.id === 'drift' && ph.speed > 5 ? ph.slipAngle * (180 / Math.PI) : null,
        driftScore: s.mode.id === 'drift' && this.settings.showDriftScore ? s.driftScore : null,
        nearMisses: s.traffic && this.settings.showStats ? s.traffic.nearMisses : null,
        distanceKm: this.settings.showStats ? s.player.distance / 1000 : null,
        lost: (Math.abs(pr.u) > s.world.road.halfWidth + 25 && !s.player.inPitLane) || (ph.speed < 1 && Math.abs(ph.slipAngle) > 1.2),
        track: s.circuit?.name ?? null,
        lap: s.timing?.timer ?? null,
        sectors: s.timing?.readout() ?? null,
        delta: s.timing?.delta() ?? null,
        pit: s.player.limiter && s.world.pitLane ? `pit limiter · ${s.world.pitLane.limitKmh} km/h` : null,
        drivetrain: s.mode.car.lowRange ? ph.drivetrainLabel() : null,
      });
    }
    // Minimap: only while driving (or paused), hidden with the HUD (H) or in the settings.
    this.minimap.setVisible(this.state !== 'menu' && !this.hud.hidden && this.settings.showMinimap);
    this.minimap.draw(s.world.road, pr.s, ph.x, ph.z, ph.heading, ph.speed, s.mode.car);
    // Tyres: on circuits, for cars whose tyres live (several compounds); hidden with the HUD.
    const tyresShown = this.state !== 'menu' && !this.hud.hidden && this.settings.showTyres && !!s.circuit && s.mode.compounds.length > 1;
    this.tyreWidget.setVisible(tyresShown);
    if (tyresShown) this.tyreWidget.update(dt, s.player.tyres);

    this.renderer.render(this.scene, this.cam.camera);
  }

  /** The transfer case key: high and low range on a car that has a low range, changed at a crawl only. */
  private toggleLowRange(s: Session): void {
    const ph = s.player.phys;
    if (!ph.p.lowRange) return;
    const low = !ph.lowRange;
    this.hud.showHint(ph.setLowRange(low) ? (low ? 'Low range · 4L' : 'High range · 4H') : 'Stop to change range', 1.5);
  }

  /** The pit limiter key: on and off where the circuit has a pit lane in play. */
  private toggleLimiter(s: Session): void {
    if (!s.circuit) return;
    if (!s.world.pitLane) {
      s.player.limiter = false;
      this.hud.showHint(s.world.pitStatus ? 'Pit lane unavailable on this circuit' : 'Pit lane not loaded yet', 3);
      return;
    }
    s.player.limiter = !s.player.limiter;
    this.hud.showHint(s.player.limiter ? `Pit limiter on · ${s.world.pitLane.limitKmh} km/h` : 'Pit limiter off', 2);
  }

  /** Developer tools (README, "Developer mode"): overlay, zone corners, pit lane recording and copy. */
  private devAction(s: Session, a: string): void {
    const pr = s.player.proj;
    const road = s.world.road;
    const id = s.circuit?.id ?? 'road';
    if (a === 'dev') {
      this.dev.toggle();
      return;
    }
    if (!road.loop) {
      this.dev.note('The tools work on circuits.');
      return;
    }
    if (a === 'devZone') {
      if (!this.devMark) {
        this.devMark = { s: pr.s, u: pr.u };
        this.dev.note(`Zone corner at s ${pr.s.toFixed(1)}, u ${pr.u.toFixed(2)}: drive to the opposite corner and press K again.`);
        return;
      }
      const under = groundAt(road, s.world.trackside, s.world.pitLane, this.devMark.s, this.devMark.u).what;
      this.dev.copy(`Zone for scripts/trackside/manual/${id}.json, "zones"`, zoneLine(road, this.devMark, { s: pr.s, u: pr.u }, under));
      this.devMark = null;
    } else if (a === 'devRecord') {
      if (!this.recorder) {
        this.recorder = new PitRecorder();
        this.dev.note('Recording the pit lane: drive it from where it leaves the track to where it joins it again, then press P.');
        return;
      }
      const lane = this.recorder.finish(road);
      this.recorder = null;
      if (typeof lane === 'string') this.dev.note(`Pit lane not recorded: ${lane}.`);
      else this.dev.copy(`Pit lane for scripts/trackside/manual/${id}.json`, pitLaneEntry(lane));
    } else if (a === 'devPitCopy') {
      const lane = s.world.trackside?.pitLane;
      if (lane) this.dev.copy(`This circuit's pit lane (${lane.source}) as a manual entry for scripts/trackside/manual/${id}.json`, pitLaneEntry(lane));
      else this.dev.note("No pit lane in this circuit's data.");
    }
  }

  /** The overlay's live lines. */
  private devLines(s: Session): string[] {
    const pr = s.player.proj;
    const w = s.world;
    const L = w.road.lapLength;
    const at = groundAt(w.road, w.trackside, w.pitLane, pr.s, pr.u);
    const lines = [
      `DEV · ${s.circuit ? `${s.circuit.id} ${s.circuit.name}` : 'road'} · s ${(L ? ((pr.s % L) + L) % L : pr.s).toFixed(1)} · u ${pr.u.toFixed(2)} · ${Math.round(s.player.phys.vx * KMH)} km/h`,
      `under the car: ${at.what} · ${at.source}`,
    ];
    if (s.circuit) {
      const pit = s.player.pit;
      lines.push(pitSummary(w.pitStatus) + (pit.inLane ? ` · in the lane${pit.inZone ? ', speed limited' : ''}` : ''));
      if (this.devMark) lines.push(`zone corner: s ${this.devMark.s.toFixed(1)}, u ${this.devMark.u.toFixed(2)}`);
      if (this.recorder) lines.push(`recording the pit lane: ${Math.round(this.recorder.length)} m (P to stop)`);
      lines.push('K: zone corner, then K: copy the zone · P: record a pit lane · O: copy the pit lane as manual · ² or `: hide');
    }
    return lines;
  }

  /** Debug/test helper exposed on window.__game. */
  debug(): Record<string, unknown> {
    const s = this.s;
    const info = this.renderer.info;
    return {
      fps: Math.round(this.fps),
      state: this.state,
      mode: s?.mode.id,
      speedKmh: s ? Math.round(s.player.phys.vx * KMH) : 0,
      s: s ? Math.round(s.player.proj.s) : 0,
      u: s ? +s.player.proj.u.toFixed(2) : 0,
      slipDeg: s ? +(s.player.phys.slipAngle * 57.3).toFixed(1) : 0,
      latG: s ? +(s.player.phys.ayF / G).toFixed(2) : 0,
      world: s?.world.stats,
      track: s?.circuit?.id ?? null,
      lap: s?.timing ? this.lapDebug(s.timing, s.ghost) : null,
      traffic: s?.traffic?.count ?? 0,
      tyres: s ? { ...s.player.tyres.serialize(), laps: s.player.tyres.history.length } : null,
      // Gearshift / overrun / limiter events since the start of the drive, and pops played.
      soundEvents: this.audio.eventCounts,
      // Engine rpm, loudest recorded loop and its playback rate (1 = as recorded).
      engineLoop: this.audio.engineLoop,
      // Rolling sound levels of the last frame (kerbs left/right and their Hz, gravel, grass, sand, plank, lock, scrub).
      rolling: Object.fromEntries(Object.entries(this.audio.rolling).map(([k, v]) => [k, +v.toFixed(2)])),
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
    };
  }

  private lapDebug(timing: LapTiming, ghost: GhostCar | null): Record<string, unknown> {
    const lap = timing.timer;
    const ref = timing.reference;
    return {
      laps: lap.laps,
      current: lap.current,
      last: lap.last,
      best: lap.best,
      valid: lap.valid,
      sectors: timing.readout(),
      lastSectors: lap.lastSectors,
      sectorBests: timing.records.best,
      delta: timing.delta(),
      reference: ref ? { time: ref.time, bytes: serializeGhost(ref).length } : null,
      ghostVisible: ghost?.visible ?? false,
    };
  }

  /** Test hook: drive with scripted controls. */
  setTestControls(c: Partial<Controls> | null): void {
    if (!c) {
      this.testControls = null;
      return;
    }
    this.testControls = { ...IDLE, handbrake: 0, ...c };
  }
  private testControls: Controls | null = null;
  private autopilot: { kmh: number; lane: number } | null = null;

  /** Test hook: follow a lane at a target speed (for long soak tests). */
  setAutopilot(kmh: number | null, lane = this.s?.mode.startLane ?? 0): void {
    this.autopilot = kmh === null ? null : { kmh, lane };
  }

  private autopilotStep(c: Controls): void {
    const s = this.s!;
    const ph = s.player.phys;
    const pr = s.player.proj;
    const ap = this.autopilot!;
    const look = s.world.road.sample(pr.s + 6 + ph.speed * 0.6);
    const dx = look.x - ph.x;
    const dz = look.z - ph.z;
    const lx = Math.cos(look.h), lz = -Math.sin(look.h);
    const tx = dx + lx * ap.lane, tz = dz + lz * ap.lane;
    const err = wrapAngle(Math.atan2(tx, tz) - ph.heading);
    c.steer = clamp((-err * 2.2) / Math.max(ph.steerLock(), 0.05) * 0.25, -1, 1);
    const dv = ap.kmh / KMH - ph.vx;
    c.throttle = clamp(dv * 0.4, 0, 1);
    c.brake = clamp(-dv * 0.3, 0, 1);
    c.handbrake = 0;
  }

  dispose(): void {
    this.loop.stop();
    this.unload();
    this.input.dispose();
    this.renderer.dispose();
    this.container.innerHTML = '';
  }
}
