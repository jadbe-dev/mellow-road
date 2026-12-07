import * as THREE from 'three';
import { dampFactor, lerpAngle, smoothstep } from '../core/math';
import type { ModeConfig } from '../modes/types';

export type CamView = 'chase' | 'cockpit';

export interface CamTarget {
  x: number;
  y: number;
  z: number;
  heading: number;
  velX: number;
  velZ: number;
  speed: number;
  forwardSpeed: number;
  body: THREE.Object3D;
}

const EYE: Record<string, [number, number, number]> = {
  sedan: [0.34, 1.45, 0.5],
  drift: [0.34, 1.38, 0.77],
  // Just above the halo's tube (0.84 m): lower, the bar hides the horizon and everything along the track.
  f1: [0, 0.95, 0.25],
  // High up behind the upright windscreen, the bonnet's edge in view.
  crawler: [0.4, 1.9, -0.05],
};

/**
 * Chase camera with a soft lag: its yaw eases towards the car heading (or
 * partly towards the velocity, nice when drifting), its position is damped,
 * and the field of view widens with speed. Collisions add a short shake.
 */
export class ChaseCamera {
  readonly camera: THREE.PerspectiveCamera;
  view: CamView = 'chase';
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private yaw = 0;
  private ready = false;
  private shake = 0;
  private orbit = 0;
  private tmp = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
  /** Camera velocity in world space (for rain streaks). */
  readonly velocity = new THREE.Vector3();
  private prev = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(60, aspect, 0.1, 5000);
  }

  kick(intensity: number): void {
    this.shake = Math.min(0.6, this.shake + intensity);
  }

  snap(): void {
    this.ready = false;
  }

  update(dt: number, t: CamTarget, mode: ModeConfig, ground: (x: number, z: number) => number, menu: boolean): void {
    const cfg = mode.camera;
    const cam = this.camera;
    this.prev.copy(cam.position);
    let fov = cfg.fov + cfg.fovGain * smoothstep(8, 90, t.speed);

    if (menu) {
      this.orbit += dt * 0.12;
      const r = 9;
      this.pos.set(t.x + Math.sin(this.orbit) * r, t.y + 2.6, t.z + Math.cos(this.orbit) * r);
      this.pos.y = Math.max(this.pos.y, ground(this.pos.x, this.pos.z) + 1);
      cam.position.copy(this.pos);
      cam.lookAt(t.x, t.y + 0.8, t.z);
      fov = 50;
      this.ready = false;
    } else if (this.view === 'cockpit') {
      const eye = EYE[mode.car.style] ?? EYE.sedan;
      t.body.updateWorldMatrix(true, false);
      cam.position.set(eye[0], eye[1], eye[2]).applyMatrix4(t.body.matrixWorld);
      t.body.getWorldQuaternion(this.q);
      cam.quaternion.copy(this.q).multiply(this.flip);
      fov += 2;
      this.ready = false;
    } else {
      let target = t.heading;
      if (t.speed > 3 && t.forwardSpeed > 0) target = lerpAngle(t.heading, Math.atan2(t.velX, t.velZ), cfg.velocityFollow);
      if (!this.ready) this.yaw = target;
      this.yaw = lerpAngle(this.yaw, target, dampFactor(cfg.yawRate, dt));
      const dist = cfg.distance * (1 + smoothstep(0, 90, t.speed) * 0.18);
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      this.tmp.set(t.x - fx * dist, t.y + cfg.height, t.z - fz * dist);
      if (!this.ready) this.pos.copy(this.tmp);
      const k = dampFactor(16, dt);
      this.pos.x += (this.tmp.x - this.pos.x) * k;
      this.pos.z += (this.tmp.z - this.pos.z) * k;
      this.pos.y += (this.tmp.y - this.pos.y) * dampFactor(7, dt);
      this.pos.y = Math.max(this.pos.y, ground(this.pos.x, this.pos.z) + 0.7);
      this.look.set(t.x + Math.sin(t.heading) * 3, t.y + cfg.lookHeight, t.z + Math.cos(t.heading) * 3);
      cam.position.copy(this.pos);
      cam.lookAt(this.look);
      this.ready = true;
    }

    if (this.shake > 0.001) {
      const s = this.shake;
      cam.position.x += (Math.random() - 0.5) * s * 0.5;
      cam.position.y += (Math.random() - 0.5) * s * 0.4;
      cam.rotateZ((Math.random() - 0.5) * s * 0.03);
      this.shake *= Math.exp(-6 * dt);
    }
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov += (fov - cam.fov) * dampFactor(3, dt);
      cam.updateProjectionMatrix();
    }
    if (dt > 0) this.velocity.copy(cam.position).sub(this.prev).divideScalar(dt);
  }
}
