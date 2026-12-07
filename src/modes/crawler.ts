import type { ModeConfig } from './types';

/**
 * Crawler: a 2.1 t short-wheelbase off-roader on 35-inch tyres, on a
 * narrow dirt trail that climbs and drops steeply through the hills, with
 * rocks to climb. A part-time transfer case (its centre locked, like 4H and
 * 4L) with a 4:1 low range gives an 84:1 crawl ratio in first: a rock is
 * climbed at walking pace on the throttle, and engine braking holds the car
 * on the way down. The axle differentials are open until the driver locks
 * them, the rear first: with a wheel unloaded on a rock, an open axle
 * spins it and goes nowhere.
 */
export const crawler: ModeConfig = {
  id: 'crawler',
  label: 'Crawler',
  tagline: 'Four-wheel drive, low range and lockers. A steep, rocky trail.',
  carTagline: '2.1 t off-roader, 84:1 in low range, lockable differentials.',
  road: {
    width: 5,
    lanes: 1,
    shoulder: 1.2,
    curvAmp: 1 / 18,
    curvScale: 70,
    curvOctaves: 2,
    straightness: 0.25,
    headingLimit: 1.6,
    // Grades up to 50 %, a third of the trail steeper than 10 %.
    elevAmp: 18,
    elevScale: 150,
    kerbs: false,
    rails: false,
    lamps: false,
    markings: 'trail',
    hillAmp: 45,
    hillScale: 200,
    treeDensity: 45,
    rockDensity: 14,
    rocks: { spacing: 9, height: 0.38, radius: 0.85 },
    colors: {
      // Packed dirt; the shoulder is looser and paler.
      asphalt: 0x86704f,
      shoulder: 0x9a8662,
      grass: 0x6f8a4a,
      grassDry: 0xa89a62,
      rock: 0x8d877e,
      foliage: [0x3f6b35, 0x55803d, 0x2f5530, 0x6d8a3c, 0x7a8f45],
      upland: 0x9a9283,
      uplandFrom: 40,
    },
  },
  car: {
    mass: 2100,
    inertia: 3400,
    wheelbase: 2.45,
    // A little front-heavy, like an off-roader with its engine ahead of the front axle.
    cgToFront: 1.15,
    track: 1.7,
    cgHeight: 0.78,
    wheelRadius: 0.45,
    // Mud-terrain tyres, aired down: a soft, progressive peak and plenty kept when they spin.
    front: { B: 7.5, C: 1.5, E: 0.1, mu: 1.05, loadSens: 0.08, nominalLoad: 5500, kappaPeak: 0.15, relax: 0.6, slideFloor: 0.85, width: 0.32 },
    rear: { B: 7.5, C: 1.5, E: 0.1, mu: 1.05, loadSens: 0.08, nominalLoad: 4800, kappaPeak: 0.15, relax: 0.6, slideFloor: 0.85, width: 0.32 },
    rollDistFront: 0.5,
    dragArea: 1.3,
    liftArea: 0,
    aeroBalance: 0.5,
    rollingRes: 0.02,
    engine: {
      torqueCurve: [
        [700, 400],
        [1500, 560],
        [2800, 600],
        [4200, 520],
        [5200, 400],
      ],
      idleRpm: 700,
      redlineRpm: 5400,
      engineBrake: 140,
      // A lazy six: soft shifts, no pops.
      sound: { cylinders: 6, brightness: 0.35, shiftCrack: 0.1, crackTone: 900, shiftDip: 0.3, shiftCut: 1, blip: 0.2, pops: 0, limiterHz: 12 },
    },
    gears: [4.3, 2.6, 1.6, 1.2, 1.0],
    reverseRatio: 4.0,
    finalDrive: 4.88,
    lowRange: 4.0,
    drivetrainEff: 0.85,
    // A quick automatic: a longer cut in low range halfway up a steep climb would roll the car back.
    shiftTime: 0.15,
    upshiftRpm: 4800,
    downshiftRpm: 1500,
    drive: 'awd',
    diff: { type: 'open', preload: 0, ratio: 0 },
    centreDiff: { type: 'locked', preload: 0, ratio: 0, split: 0.5 },
    tractionControl: true,
    brakeForce: 22000,
    brakeBias: 0.62,
    handbrakeForce: 6000,
    maxSteer: 0.62,
    steerSpeedRef: 14,
    minSteer: 0.12,
    steerRate: 2.2,
    wheelInertia: 2.5,
    engineInertia: 0.25,
    // Long, soft travel: the body heaves, pitches and rolls far more than a road car's.
    suspension: { freqFront: 1.2, freqRear: 1.3, damping: 0.4, stops: { heave: 0.3, pitch: 0.3, roll: 0.3 }, wheelTravel: 0.35 },
    body: { length: 4.3, width: 1.95, height: 1.9 },
    rollPerG: 12,
    assist: { slipAngle: 0.15, stiffness: 20, damping: 2, driftThrottle: false },
    style: 'crawler',
    color: 0x5b6b3a,
  },
  traffic: null,
  camera: { distance: 7.5, height: 3, lookHeight: 1.3, fov: 60, fovGain: 6, yawRate: 2.5, velocityFollow: 0.4 },
  startSpeedKmh: 0,
  startLane: 0,
  assistScale: 1,
  compounds: ['road'],
};
