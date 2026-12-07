import type { TyreParams } from '../vehicle/tyre';
import type { CompoundId } from '../vehicle/tyreWear';
import type { RockParams } from '../world/rocks';

export type ModeId = 'f1' | 'drift' | 'highway' | 'crawler';

export interface RoadParams {
  /** Asphalt width in metres. */
  width: number;
  lanes: number;
  /** Width of the paved/gravel shoulder on each side. */
  shoulder: number;
  /** Shoulder on the left side when it differs (motorway: hard shoulder right, narrow verge left). */
  shoulderLeft?: number;
  /** Peak curvature (1/m). 1/curvAmp is the tightest radius. */
  curvAmp: number;
  /** Wavelength (m) of the curvature noise. */
  curvScale: number;
  curvOctaves: number;
  /** 0..1 dead-zone applied to the curvature noise to create straights. */
  straightness: number;
  /** Max deviation of the road heading from its mean direction (rad). */
  headingLimit: number;
  elevAmp: number;
  elevScale: number;
  kerbs: boolean;
  rails: boolean;
  lamps: boolean;
  /** Paint on the road: a circuit's edge lines, a country road's, a motorway's lanes, or none on a dirt trail (two darker ruts). */
  markings: 'f1' | 'country' | 'highway' | 'trail';
  hillAmp: number;
  hillScale: number;
  treeDensity: number;
  rockDensity: number;
  colors: {
    asphalt: number;
    shoulder: number;
    grass: number;
    grassDry: number;
    rock: number;
    foliage: number[];
    /** Ground colour above `uplandFrom` metres (a city's ground giving way to scrubland on the hills). */
    upland?: number;
    uplandFrom?: number;
  };
  /** Corners tighter than this radius (m) get red and white kerbs on circuits (default 260). */
  kerbRadius?: number;
  /** Rocks strewn on the road (a dirt trail), felt by the wheels and drawn with the road; none by default. */
  rocks?: RockParams;
}

/** Sound character of an engine (plain data: the audio code reads it, the mode config does not depend on it). */
export interface EngineSound {
  /** Synth: cylinder count (sets the firing frequency) and brightness (0..1). */
  cylinders: number;
  brightness: number;
  /** Level of the dry crack of an upshift (0 = none). */
  shiftCrack: number;
  /** Centre of that crack (Hz): high rings narrow and metallic, low sounds soft. */
  crackTone: number;
  /** How far the engine sound dips while an upshift cuts the drive (0..1). */
  shiftDip: number;
  /**
   * How much of the engine's load the sound loses while an upshift cuts the
   * drive (0..1): 1 is a road gearbox, the note goes dull and quiet as if the
   * driver lifted; 0 is a seamless racing gearbox, the note keeps its load and
   * only shiftDip is heard.
   */
  shiftCut: number;
  /** Strength of the throttle blip heard on a downshift (0..1). */
  blip: number;
  /** Level of the pops and crackles after a lift-off at high revs (0 = none, 1 = a tuned drift car). */
  pops: number;
  /** Rate (Hz) at which the rev limiter chops the sound. */
  limiterHz: number;
}

export interface EngineParams {
  /** [rpm, torque N·m] points, linearly interpolated. */
  torqueCurve: [number, number][];
  idleRpm: number;
  redlineRpm: number;
  /** Engine braking torque (N·m) at redline with closed throttle. */
  engineBrake: number;
  /** Sound character: synth, gearshifts, overrun pops, rev limiter. */
  sound: EngineSound;
}

/**
 * A differential. open: equal torque (an unloaded wheel spins); lsd:
 * clutch-type limited slip, transfers up to preload + ratio·|T| to the
 * slower side; locked: both sides turn together.
 */
export interface DiffParams {
  type: 'open' | 'lsd' | 'locked';
  preload: number;
  ratio: number;
}

export interface CarParams {
  mass: number;
  /** Yaw inertia (kg·m²). */
  inertia: number;
  wheelbase: number;
  /** Distance from CG to front axle. */
  cgToFront: number;
  track: number;
  cgHeight: number;
  wheelRadius: number;
  front: TyreParams;
  rear: TyreParams;
  /** Front share of lateral load transfer (roll stiffness distribution). */
  rollDistFront: number;
  /** Cd·A (m²). */
  dragArea: number;
  /** Cl·A (m²), downforce. */
  liftArea: number;
  /** Front share of downforce. */
  aeroBalance: number;
  rollingRes: number;
  engine: EngineParams;
  gears: number[];
  reverseRatio: number;
  finalDrive: number;
  drivetrainEff: number;
  shiftTime: number;
  upshiftRpm: number;
  downshiftRpm: number;
  drive: 'rwd' | 'fwd' | 'awd';
  /** Caps drive force at what the tyre can take (keeps F1 launches sane). */
  tractionControl: boolean;
  /** Max total brake force (N). */
  brakeForce: number;
  brakeBias: number;
  /** Handbrake force demand on the rear axle (N). */
  handbrakeForce: number;
  /** Max road-wheel steering angle at rest (rad). */
  maxSteer: number;
  /** Speed (m/s) at which the steering lock is halved (lock ∝ 1 / (1 + (v/ref)²)). */
  steerSpeedRef: number;
  /** Minimum lock kept at very high speed (rad). */
  minSteer: number;
  /** Steering actuator rate (rad/s). */
  steerRate: number;
  /** Inertia of one wheel + brake disc (kg·m²). */
  wheelInertia: number;
  /** Engine + flywheel inertia (kg·m²), felt at the wheels through the gearing. */
  engineInertia: number;
  /** Driven-axle differential (both axles of a four-wheel drive, unless diffFront is given). */
  diff: DiffParams;
  /** Four-wheel drive: the front axle's differential when it differs from `diff`, which is then the rear's. */
  diffFront?: DiffParams;
  /**
   * Four-wheel drive: the centre differential between the axles. `split` is
   * the front axle's share of the drive torque. Open, each axle keeps its
   * share whatever the other does; lsd, up to preload + ratio·|T| goes to
   * the slower axle; locked, both axles turn together (a part-time 4x4).
   * Default: open, 40 % front.
   */
  centreDiff?: DiffParams & { split: number };
  /** Transfer case: ratio of the low range (2–4 on an off-roader), multiplying every gear. None without one. */
  lowRange?: number;
  /**
   * Suspension: ride frequencies (Hz) and damping ratio. Anti-roll bars are
   * derived from rollPerG and rollDistFront.
   */
  suspension: {
    freqFront: number;
    freqRear: number;
    damping: number;
    /** How far the body may heave (m), pitch and roll (rad) on its springs. Default: BODY_STOPS, a road car's. */
    stops?: BodyStops;
    /** How far each wheel is drawn up or down to meet its own patch of ground (m). Default: 0.15. */
    wheelTravel?: number;
  };
  /** Body dimensions for collisions and rendering. */
  body: { length: number; width: number; height: number };
  /** Steady-state body roll (degrees per g of lateral acceleration). */
  rollPerG: number;
  /**
   * Driving aid tuning (scaled by the player's "Driving aid").
   * slipAngle: body slip (rad) the stability torque lets the car reach freely;
   * stiffness / damping: strength of the restoring yaw moment (1/s², 1/s);
   * driftThrottle: throttle sets the rear wheelspin target (drift mode).
   */
  assist: { slipAngle: number; stiffness: number; damping: number; driftThrottle: boolean };
  style: 'f1' | 'drift' | 'sedan' | 'crawler';
  color: number;
}

/** Limits of the sprung body's motion: heave (m), pitch and roll (rad). */
export interface BodyStops {
  heave: number;
  pitch: number;
  roll: number;
}

export interface TrafficParams {
  /** Vehicles per km per lane at density 1. */
  perKmPerLane: number;
  /** Desired speed range per lane, rightmost first (km/h). */
  laneSpeeds: [number, number][];
  truckShare: number;
  laneChangeRate: number;
}

export interface ModeConfig {
  id: ModeId;
  label: string;
  tagline: string;
  /** Short description of the car alone (shown when a real circuit is chosen). */
  carTagline: string;
  road: RoadParams;
  car: CarParams;
  traffic: TrafficParams | null;
  camera: { distance: number; height: number; lookHeight: number; fov: number; fovGain: number; yawRate: number; velocityFollow: number };
  startSpeedKmh: number;
  /** Lateral offset of the start position (m, positive = left). */
  startLane: number;
  /** Multiplies the player's "Driving aid" for this mode (drift needs more, the realistic highway less). */
  assistScale: number;
  /** Tyre compounds this car can run, the default first. */
  compounds: readonly CompoundId[];
}
