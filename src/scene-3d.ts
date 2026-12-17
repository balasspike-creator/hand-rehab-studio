/**
 * High-performance 60 FPS Pooled Three.js Exergaming Engine.
 * - Zero allocations inside the animation loop (Object Pooling + InstancedMesh)
 * - Adaptive DPR: <= 1.5 mobile, <= 2.0 desktop
 * - 5 dedicated dynamic 3D game worlds:
 *     1. Finger Synth (4 perspective neon lanes + instanced musical orbs)
 *     2. Aero-Wrist (futuristic glider + tilted portal rings + speed stars)
 *     3. Pulse Forge (stylized 3D hand + plasma core + hex shield + shockwave + crystals)
 *     4. Bubble Rescue (crystal bubbles + stability halos + matching portals)
 *     5. Aurora Flow (AdditiveBlending dynamic Ribbon Mesh + scrolling star coins)
 */

import * as THREE from 'three';
import {
  LANE_COLORS_HEX,
  type ExerciseId,
  type GameSnapshot,
  type ParticleBurstEvent,
} from './exercises';
import {
  buildDemoLandmarks,
  FINGER_CHAINS,
  HAND_CONNECTIONS,
  lerp,
  type FingerId,
  type HandKinematicsFrame,
  type HandSide,
  type Vec3,
} from './kinematics';
import type { AppTheme } from './storage';

export interface SceneUpdateInput {
  mode: 'idle' | 'game' | 'rest';
  gameId: ExerciseId;
  handSide: HandSide;
  worldLandmarks3D: readonly Vec3[] | null;
  kinematics: HandKinematicsFrame | null;
  snapshot: GameSnapshot | null;
  dtSec: number;
  timeSec: number;
}

interface PooledParticle {
  active: boolean;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; maxLife: number;
  size: number;
  colorHex: number;
}

const MAX_PARTICLES = 160;
const MAX_STARS = 180;
const MAX_SYNTH_ORBS = 32;
const MAX_CRYSTALS = 24;
const MAX_AURORA_STARS = 48;
const MAX_PORTAL_RINGS = 10;
const RIBBON_SEGMENTS = 36;
const WORLD_SCALE = 14.8;
const LANE_XS = [-1.35, -0.45, 0.45, 1.35] as const;

const FLEX_EXT = new THREE.Color(0xcbd5e1);
const FLEX_MINT = new THREE.Color(0x2dd4bf);
const FLEX_AMBER = new THREE.Color(0xf59e0b);
const FLEX_CORAL = new THREE.Color(0xfb7185);

export class RehabScene3D {
  private readonly container: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private theme: AppTheme = 'dark';

  // Reusable scratch objects (zero per-frame GC)
  private readonly dummy = new THREE.Object3D();
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private readonly upVec = new THREE.Vector3(0, 1, 0);

  // Global pooled particles + starfield
  private particleMesh: THREE.InstancedMesh | null = null;
  private particles: PooledParticle[] = [];
  private starMesh: THREE.InstancedMesh | null = null;
  private starPos: Float32Array = new Float32Array(MAX_STARS * 3);

  // 1. Finger Synth group
  private synthGroup = new THREE.Group();
  private synthPads: THREE.Mesh[] = [];
  private synthOrbMesh: THREE.InstancedMesh | null = null;

  // 2. Aero-Wrist group
  private aeroGroup = new THREE.Group();
  private gliderGroup = new THREE.Group();
  private gliderThruster: THREE.Mesh | null = null;
  private portalRings: THREE.Mesh[] = [];

  // 3. Pulse Forge group + stylized 3D hand
  private forgeGroup = new THREE.Group();
  private handGroup = new THREE.Group();
  private jointMeshes: THREE.Mesh[] = [];
  private boneMeshes: THREE.Mesh[] = [];
  private palmCore: THREE.Mesh | null = null;
  private shockwaveRing: THREE.Mesh | null = null;
  private hexShield: THREE.Mesh | null = null;
  private beamRing: THREE.Mesh | null = null;
  private crystalMesh: THREE.InstancedMesh | null = null;

  // 4. Bubble Rescue group
  private bubbleGroup = new THREE.Group();
  private bubbleMeshes: THREE.Mesh[] = [];
  private bubbleHaloMeshes: THREE.Mesh[] = [];
  private bubbleCursorMesh: THREE.Mesh | null = null;

  // 5. Aurora Flow group
  private auroraGroup = new THREE.Group();
  private ribbonMesh: THREE.Mesh | null = null;
  private ribbonYHistory: Float32Array = new Float32Array(RIBBON_SEGMENTS);
  private ribbonWHistory: Float32Array = new Float32Array(RIBBON_SEGMENTS);
  private auroraStarMesh: THREE.InstancedMesh | null = null;

  constructor(container: HTMLElement, initialTheme: AppTheme = 'dark') {
    this.container = container;
    this.theme = initialTheme;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 0.6, size: 0.08, colorHex: 0x2dd4bf,
      });
    }
    for (let i = 0; i < MAX_STARS; i++) {
      this.starPos[i * 3] = (Math.random() - 0.5) * 14;
      this.starPos[i * 3 + 1] = (Math.random() - 0.5) * 8;
      this.starPos[i * 3 + 2] = -Math.random() * 20;
    }
    this.ribbonYHistory.fill(0.5);
    this.ribbonWHistory.fill(0.14);
    this.init();
  }

  public setTheme(theme: AppTheme): void {
    this.theme = theme;
    if (!this.scene) return;
    const bgHex = theme === 'dark' ? 0x070b13 : 0xeef4f5;
    this.scene.background = new THREE.Color(bgHex);
    this.scene.fog = new THREE.Fog(bgHex, 8, 26);
  }

  private init(): void {
    try {
      const scene = new THREE.Scene();
      const width = Math.max(this.container.clientWidth, 320);
      const height = Math.max(this.container.clientHeight, 260);
      const camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 45);
      camera.position.set(0, 0.35, 5.2);

      const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2.0));
      renderer.setSize(width, height);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;

      this.container.innerHTML = '';
      this.container.appendChild(renderer.domElement);

      // Studio lighting
      scene.add(new THREE.HemisphereLight(0xe0f2fe, 0x0f172a, 1.0));
      const key = new THREE.DirectionalLight(0xffffff, 1.25);
      key.position.set(3, 5, 5);
      scene.add(key);
      const rim = new THREE.DirectionalLight(0x2dd4bf, 0.9);
      rim.position.set(-4, 2, -3);
      scene.add(rim);

      this.scene = scene;
      this.camera = camera;
      this.renderer = renderer;
      this.setTheme(this.theme);

      this.buildStarfieldAndParticles(scene);
      this.buildFingerSynthScene();
      this.buildAeroWristScene();
      this.buildPulseForgeScene();
      this.buildBubbleRescueScene();
      this.buildAuroraFlowScene();

      scene.add(this.synthGroup);
      scene.add(this.aeroGroup);
      scene.add(this.forgeGroup);
      scene.add(this.bubbleGroup);
      scene.add(this.auroraGroup);

      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.container);
    } catch {
      this.container.innerHTML =
        '<div class="webgl-fallback">Modo simplificado (WebGL indisponível). Os jogos e métricas continuam ativos.</div>';
    }
  }

  private buildStarfieldAndParticles(scene: THREE.Scene): void {
    const sGeo = new THREE.SphereGeometry(0.045, 6, 6);
    const sMat = new THREE.MeshBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.65 });
    this.starMesh = new THREE.InstancedMesh(sGeo, sMat, MAX_STARS);
    scene.add(this.starMesh);

    const pGeo = new THREE.SphereGeometry(0.08, 8, 8);
    const pMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.particleMesh = new THREE.InstancedMesh(pGeo, pMat, MAX_PARTICLES);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.particleMesh);
  }

  private buildFingerSynthScene(): void {
    const railGeo = new THREE.BoxGeometry(0.06, 0.04, 12.5);
    const padGeo = new THREE.CylinderGeometry(0.32, 0.36, 0.08, 24);
    for (let i = 0; i < 4; i++) {
      const hex = LANE_COLORS_HEX[i]!;
      const rail = new THREE.Mesh(
        railGeo,
        new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.42 }),
      );
      rail.position.set(LANE_XS[i]!, -0.82, -5.1);
      this.synthGroup.add(rail);

      const pad = new THREE.Mesh(
        padGeo,
        new THREE.MeshStandardMaterial({
          color: hex,
          emissive: hex,
          emissiveIntensity: 0.3,
          roughness: 0.25,
        }),
      );
      pad.position.set(LANE_XS[i]!, -0.78, 0.85);
      this.synthGroup.add(pad);
      this.synthPads.push(pad);
    }

    const bar = new THREE.Mesh(
      new THREE.BoxGeometry(4.0, 0.05, 0.09),
      new THREE.MeshBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.72 }),
    );
    bar.position.set(0, -0.78, 0.85);
    this.synthGroup.add(bar);

    const orbGeo = new THREE.SphereGeometry(0.24, 16, 16);
    const orbMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.synthOrbMesh = new THREE.InstancedMesh(orbGeo, orbMat, MAX_SYNTH_ORBS);
    this.synthOrbMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.synthGroup.add(this.synthOrbMesh);
    this.synthGroup.visible = false;
  }

  private buildAeroWristScene(): void {
    // Sleek futuristic glider
    const body = new THREE.Mesh(
      new THREE.ConeGeometry(0.22, 1.15, 6),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.55, roughness: 0.2 }),
    );
    body.rotation.x = -Math.PI / 2;
    const wings = new THREE.Mesh(
      new THREE.BoxGeometry(1.9, 0.045, 0.44),
      new THREE.MeshStandardMaterial({
        color: 0x2dd4bf,
        emissive: 0x0f766e,
        emissiveIntensity: 0.45,
        metalness: 0.4,
        roughness: 0.25,
      }),
    );
    wings.position.set(0, 0, 0.14);
    this.gliderThruster = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 12, 12),
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.gliderThruster.position.set(0, 0, 0.6);
    this.gliderGroup.add(body, wings, this.gliderThruster);
    this.gliderGroup.position.set(0, 0, 0.8);
    this.aeroGroup.add(this.gliderGroup);

    // Pooled tunnel portal rings
    const ringGeo = new THREE.TorusGeometry(1.38, 0.075, 12, 40);
    for (let i = 0; i < MAX_PORTAL_RINGS; i++) {
      const m = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.8 }),
      );
      // Alignment notch bar on top of each portal so tilt angle reads unmistakably
      const bar = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 0.07, 0.07),
        new THREE.MeshBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.55 }),
      );
      m.add(bar);
      m.visible = false;
      this.aeroGroup.add(m);
      this.portalRings.push(m);
    }
    this.aeroGroup.visible = false;
  }

  private buildPulseForgeScene(): void {
    const jointGeo = new THREE.SphereGeometry(0.085, 14, 14);
    const boneGeo = new THREE.CylinderGeometry(0.038, 0.052, 1, 12);
    for (let i = 0; i < 21; i++) {
      const jm = new THREE.Mesh(
        jointGeo,
        new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.25, metalness: 0.1 }),
      );
      this.handGroup.add(jm);
      this.jointMeshes.push(jm);
    }
    for (let i = 0; i < HAND_CONNECTIONS.length; i++) {
      const bm = new THREE.Mesh(
        boneGeo,
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.35, transparent: true, opacity: 0.9 }),
      );
      this.handGroup.add(bm);
      this.boneMeshes.push(bm);
    }
    this.forgeGroup.add(this.handGroup);

    this.palmCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 20, 20),
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.forgeGroup.add(this.palmCore);

    this.shockwaveRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.0, 0.07, 12, 48),
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.forgeGroup.add(this.shockwaveRing);

    this.hexShield = new THREE.Mesh(
      new THREE.CircleGeometry(1.55, 6),
      new THREE.MeshBasicMaterial({
        color: 0x2dd4bf,
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.hexShield.position.set(0, 0, 0.55);
    this.forgeGroup.add(this.hexShield);

    this.beamRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.15, 0.08, 12, 6),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 }),
    );
    this.beamRing.visible = false;
    this.forgeGroup.add(this.beamRing);

    const cGeo = new THREE.OctahedronGeometry(0.26, 0);
    const cMat = new THREE.MeshStandardMaterial({
      color: 0xfb7185,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.45,
      roughness: 0.2,
    });
    this.crystalMesh = new THREE.InstancedMesh(cGeo, cMat, MAX_CRYSTALS);
    this.crystalMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.forgeGroup.add(this.crystalMesh);
    this.forgeGroup.visible = false;
  }

  private buildBubbleRescueScene(): void {
    const portalGeo = new THREE.TorusGeometry(0.88, 0.08, 16, 48);
    const leftPortal = new THREE.Mesh(
      portalGeo,
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.78 }),
    );
    leftPortal.position.set(-2.15, 0, -0.35);
    const rightPortal = new THREE.Mesh(
      portalGeo,
      new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.78 }),
    );
    rightPortal.position.set(2.15, 0, -0.35);
    this.bubbleGroup.add(leftPortal, rightPortal);

    const bGeo = new THREE.SphereGeometry(0.32, 24, 24);
    const hGeo = new THREE.TorusGeometry(0.41, 0.032, 12, 36);
    for (let i = 0; i < 6; i++) {
      const bm = new THREE.Mesh(
        bGeo,
        new THREE.MeshStandardMaterial({
          color: 0x38bdf8,
          emissive: 0x38bdf8,
          emissiveIntensity: 0.35,
          transparent: true,
          opacity: 0.78,
          roughness: 0.1,
        }),
      );
      const hm = new THREE.Mesh(
        hGeo,
        new THREE.MeshBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.75 }),
      );
      bm.visible = false;
      hm.visible = false;
      this.bubbleGroup.add(bm, hm);
      this.bubbleMeshes.push(bm);
      this.bubbleHaloMeshes.push(hm);
    }

    this.bubbleCursorMesh = new THREE.Mesh(
      new THREE.TorusGeometry(0.18, 0.035, 12, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }),
    );
    this.bubbleGroup.add(this.bubbleCursorMesh);
    this.bubbleGroup.visible = false;
  }

  private buildAuroraFlowScene(): void {
    // Dynamic ribbon geometry (zero allocations on update!)
    const verts = new Float32Array(RIBBON_SEGMENTS * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < RIBBON_SEGMENTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    const rGeo = new THREE.BufferGeometry();
    rGeo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    rGeo.setIndex(indices);
    const rMat = new THREE.MeshBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ribbonMesh = new THREE.Mesh(rGeo, rMat);
    this.auroraGroup.add(this.ribbonMesh);

    const starGeo = new THREE.OctahedronGeometry(0.18, 0);
    const starMat = new THREE.MeshBasicMaterial({ color: 0xfde047 });
    this.auroraStarMesh = new THREE.InstancedMesh(starGeo, starMat, MAX_AURORA_STARS);
    this.auroraStarMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.auroraGroup.add(this.auroraStarMesh);
    this.auroraGroup.visible = false;
  }

  private spawnBurst(b: ParticleBurstEvent): void {
    let spawned = 0;
    for (let i = 0; i < this.particles.length && spawned < b.count; i++) {
      const p = this.particles[i]!;
      if (p.active) continue;
      const theta = Math.random() * Math.PI * 2;
      const spd = 1.2 + Math.random() * 2.8;
      p.active = true;
      p.x = b.x;
      p.y = b.y;
      p.z = b.z;
      p.vx = Math.cos(theta) * spd;
      p.vy = Math.sin(theta) * spd;
      p.vz = (Math.random() - 0.5) * 1.8;
      p.life = 0;
      p.maxLife = 0.42 + Math.random() * 0.25;
      p.size = 0.7 + Math.random() * 0.9;
      p.colorHex = b.colorHex;
      spawned += 1;
    }
  }

  private updateParticlesAndStars(dt: number, boost: boolean): void {
    if (this.starMesh) {
      const zSpeed = boost ? 12 : 4.2;
      for (let i = 0; i < MAX_STARS; i++) {
        let z = this.starPos[i * 3 + 2]! + zSpeed * dt;
        if (z > 3.5) z = -20;
        this.starPos[i * 3 + 2] = z;
        this.dummy.position.set(this.starPos[i * 3]!, this.starPos[i * 3 + 1]!, z);
        this.dummy.scale.setScalar(boost ? 1.25 : 0.9);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.starMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.starMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.particleMesh) {
      for (let i = 0; i < MAX_PARTICLES; i++) {
        const p = this.particles[i]!;
        if (!p.active) {
          this.dummy.scale.setScalar(0);
          this.dummy.updateMatrix();
          this.particleMesh.setMatrixAt(i, this.dummy.matrix);
          continue;
        }
        p.life += dt;
        if (p.life >= p.maxLife) {
          p.active = false;
          this.dummy.scale.setScalar(0);
          this.dummy.updateMatrix();
          this.particleMesh.setMatrixAt(i, this.dummy.matrix);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vy -= 1.2 * dt;
        const fade = 1 - p.life / p.maxLife;
        this.dummy.position.set(p.x, p.y, p.z);
        this.dummy.scale.setScalar(p.size * fade);
        this.dummy.updateMatrix();
        this.particleMesh.setMatrixAt(i, this.dummy.matrix);
        this.tmpColor.setHex(p.colorHex);
        this.particleMesh.setColorAt(i, this.tmpColor);
      }
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateHandMesh(points: readonly Vec3[], kinematics: HandKinematicsFrame | null): void {
    for (let i = 0; i < 21; i++) {
      const p = points[i];
      const jm = this.jointMeshes[i];
      if (p && jm) jm.position.set(-p.x * WORLD_SCALE, -p.y * WORLD_SCALE, -p.z * WORLD_SCALE);
    }
    for (let i = 0; i < HAND_CONNECTIONS.length; i++) {
      const [a, b] = HAND_CONNECTIONS[i]!;
      const bm = this.boneMeshes[i];
      const jA = this.jointMeshes[a];
      const jB = this.jointMeshes[b];
      if (!bm || !jA || !jB) continue;
      this.tmpA.copy(jA.position);
      this.tmpB.copy(jB.position);
      bm.position.copy(this.tmpA).add(this.tmpB).multiplyScalar(0.5);
      this.tmpDir.subVectors(this.tmpB, this.tmpA);
      const len = this.tmpDir.length();
      if (len > 1e-4) {
        bm.scale.set(1, len, 1);
        bm.quaternion.setFromUnitVectors(this.upVec, this.tmpDir.normalize());
        bm.visible = true;
      } else bm.visible = false;
    }
    if (kinematics) {
      (['index', 'middle', 'ring', 'pinky'] as FingerId[]).forEach((f) => {
        const ang = kinematics.fingerAngles[f];
        const ch = FINGER_CHAINS[f];
        const paint = (idx: number, deg: number): void => {
          const mat = this.jointMeshes[idx]?.material as THREE.MeshStandardMaterial | undefined;
          if (!mat) return;
          if (deg < 20) mat.color.copy(FLEX_EXT);
          else if (deg < 55) mat.color.copy(FLEX_MINT);
          else if (deg < 80) mat.color.copy(FLEX_AMBER);
          else mat.color.copy(FLEX_CORAL);
        };
        paint(ch.mcp, ang.mcpDeg);
        paint(ch.pip, ang.pipDeg);
        paint(ch.dip, ang.dipDeg);
      });
    }
  }

  public update(input: SceneUpdateInput): void {
    if (!this.renderer || !this.scene || !this.camera) return;
    const { mode, gameId, handSide, kinematics, snapshot, dtSec, timeSec } = input;

    if (snapshot?.bursts) {
      for (const b of snapshot.bursts) this.spawnBurst(b);
    }

    this.synthGroup.visible = mode === 'game' && gameId === 'finger-synth';
    this.aeroGroup.visible = mode === 'game' && gameId === 'aero-wrist';
    this.forgeGroup.visible = mode === 'game' && gameId === 'pulse-forge';
    this.bubbleGroup.visible = mode === 'game' && gameId === 'bubble-rescue';
    this.auroraGroup.visible = mode === 'game' && gameId === 'aurora-flow';

    if (this.synthGroup.visible && snapshot) {
      this.camera.position.set(0, 1.35, 4.9);
      this.camera.lookAt(0, -0.5, -2.2);
      for (let i = 0; i < 4; i++) {
        const mat = this.synthPads[i]!.material as THREE.MeshStandardMaterial;
        const active = snapshot.synthLaneActive[i];
        mat.emissiveIntensity = active ? 1.5 : 0.25;
        this.synthPads[i]!.scale.setScalar(active ? 1.24 : 1.0);
      }
      if (this.synthOrbMesh) {
        let idx = 0;
        for (const n of snapshot.synthNotes) {
          if (n.hit || idx >= MAX_SYNTH_ORBS) continue;
          const z = lerp(-11.0, 0.85, n.progress);
          this.dummy.position.set(LANE_XS[n.lane] ?? 0, -0.62, z);
          this.dummy.scale.setScalar(n.missed ? 0.45 : 1.0 + Math.sin(timeSec * 8 + n.id) * 0.08);
          this.dummy.updateMatrix();
          this.synthOrbMesh.setMatrixAt(idx, this.dummy.matrix);
          this.tmpColor.setHex(LANE_COLORS_HEX[n.lane] ?? 0x2dd4bf);
          this.synthOrbMesh.setColorAt(idx, this.tmpColor);
          idx += 1;
        }
        for (let i = idx; i < MAX_SYNTH_ORBS; i++) {
          this.dummy.scale.setScalar(0);
          this.dummy.updateMatrix();
          this.synthOrbMesh.setMatrixAt(i, this.dummy.matrix);
        }
        this.synthOrbMesh.instanceMatrix.needsUpdate = true;
        if (this.synthOrbMesh.instanceColor) this.synthOrbMesh.instanceColor.needsUpdate = true;
      }
    } else if (this.aeroGroup.visible && snapshot) {
      this.camera.position.set(0, 0.5, 4.9);
      this.camera.lookAt(0, 0, -4);
      const bankRad = ((snapshot.aeroGliderAngleDeg - 90) * Math.PI) / 180;
      this.gliderGroup.position.set(0, snapshot.aeroGliderY, 0.7);
      this.gliderGroup.rotation.z = -bankRad;
      if (this.gliderThruster) {
        this.gliderThruster.scale.setScalar(snapshot.aeroBoostActive ? 1.8 : 1.0);
        (this.gliderThruster.material as THREE.MeshBasicMaterial).color.setHex(
          snapshot.aeroBoostActive ? 0xfbbf24 : 0x22d3ee,
        );
      }
      for (let i = 0; i < MAX_PORTAL_RINGS; i++) {
        const ring = this.portalRings[i]!;
        const p = snapshot.aeroPortals[i];
        if (!p) {
          ring.visible = false;
          continue;
        }
        ring.visible = true;
        ring.position.set(0, p.targetY, lerp(-16.5, 1.2, p.progress));
        ring.rotation.z = -((p.targetAngleDeg - 90) * Math.PI) / 180;
        const rMat = ring.material as THREE.MeshBasicMaterial;
        rMat.color.setHex(p.cleared ? 0x10b981 : p.isBoost ? 0xf59e0b : 0x22d3ee);
      }
    } else if (this.forgeGroup.visible && snapshot) {
      this.camera.position.set(0, 0.1, 5.2);
      this.camera.lookAt(0, 0, 0);
      const pts =
        input.worldLandmarks3D && input.worldLandmarks3D.length === 21
          ? input.worldLandmarks3D
          : buildDemoLandmarks({ handSide, openness: 0.55 }).worldLandmarks3D;
      this.updateHandMesh(pts, kinematics);

      if (this.palmCore) {
        this.palmCore.scale.setScalar(0.3 + snapshot.forgeCharge * 1.45);
        (this.palmCore.material as THREE.MeshBasicMaterial).opacity = 0.25 + snapshot.forgeCharge * 0.65;
      }
      if (this.shockwaveRing) {
        const age = snapshot.forgeShockwaveAge;
        this.shockwaveRing.visible = age < 0.75;
        if (age < 0.75) {
          this.shockwaveRing.scale.setScalar(0.4 + age * 5.2);
          (this.shockwaveRing.material as THREE.MeshBasicMaterial).opacity = (1 - age / 0.75) * 0.9;
        }
      }
      if (this.hexShield) {
        (this.hexShield.material as THREE.MeshBasicMaterial).opacity = snapshot.forgeShieldActive ? 0.36 : 0;
        this.hexShield.rotation.z = timeSec * 0.4;
      }
      let cIdx = 0;
      let sawBeam = false;
      for (const e of snapshot.forgeEntities) {
        if (e.kind === 'beam' && this.beamRing) {
          sawBeam = true;
          this.beamRing.visible = true;
          this.beamRing.position.set(0, 0, lerp(-8.5, 0.7, e.progress));
          this.beamRing.rotation.z = timeSec * 1.2;
        } else if (e.kind === 'crystal' && this.crystalMesh && cIdx < MAX_CRYSTALS) {
          const r = e.radius * (1.25 - e.progress * 0.68);
          this.dummy.position.set(Math.cos(e.angleRad) * r, Math.sin(e.angleRad) * r, lerp(-3, 0, e.progress));
          this.dummy.rotation.set(timeSec * 1.8 + e.id, timeSec * 1.3, 0);
          this.dummy.scale.setScalar(0.85 + e.progress * 0.35);
          this.dummy.updateMatrix();
          this.crystalMesh.setMatrixAt(cIdx, this.dummy.matrix);
          cIdx += 1;
        }
      }
      if (!sawBeam && this.beamRing) this.beamRing.visible = false;
      if (this.crystalMesh) {
        for (let i = cIdx; i < MAX_CRYSTALS; i++) {
          this.dummy.scale.setScalar(0);
          this.dummy.updateMatrix();
          this.crystalMesh.setMatrixAt(i, this.dummy.matrix);
        }
        this.crystalMesh.instanceMatrix.needsUpdate = true;
      }
    } else if (this.bubbleGroup.visible && snapshot) {
      this.camera.position.set(0, 0.0, 5.2);
      this.camera.lookAt(0, 0, 0);
      for (let i = 0; i < this.bubbleMeshes.length; i++) {
        const bm = this.bubbleMeshes[i]!;
        const hm = this.bubbleHaloMeshes[i]!;
        const item = snapshot.bubbleItems[i];
        if (!item) {
          bm.visible = false;
          hm.visible = false;
          continue;
        }
        bm.visible = true;
        hm.visible = true;
        const shake = snapshot.bubbleTremorWarn && item.grabbed ? Math.sin(timeSec * 45) * 0.05 : 0;
        bm.position.set(item.x * 2.15 + shake, item.y * 1.45, 0);
        hm.position.copy(bm.position);
        const col = item.color === 'blue' ? 0x38bdf8 : 0xfbbf24;
        (bm.material as THREE.MeshStandardMaterial).color.setHex(col);
        (bm.material as THREE.MeshStandardMaterial).emissive.setHex(col);
        (hm.material as THREE.MeshBasicMaterial).color.setHex(
          item.smoothIntact ? 0x2dd4bf : 0xfb7185,
        );
        bm.scale.setScalar(item.grabbed ? 1.16 : 1.0);
      }
      if (this.bubbleCursorMesh) {
        this.bubbleCursorMesh.position.set(snapshot.bubbleCursorX * 2.15, snapshot.bubbleCursorY * 1.45, 0.25);
        this.bubbleCursorMesh.scale.setScalar(snapshot.bubblePinching ? 0.72 : 1.12);
        (this.bubbleCursorMesh.material as THREE.MeshBasicMaterial).color.setHex(
          snapshot.bubblePinching ? 0x2dd4bf : 0xffffff,
        );
      }
    } else if (this.auroraGroup.visible && snapshot) {
      this.camera.position.set(0, 0.1, 5.2);
      this.camera.lookAt(0, 0, 0);
      // Scroll ribbon history leftwards
      for (let i = RIBBON_SEGMENTS - 1; i > 0; i--) {
        this.ribbonYHistory[i] = this.ribbonYHistory[i - 1]!;
        this.ribbonWHistory[i] = this.ribbonWHistory[i - 1]!;
      }
      this.ribbonYHistory[0] = snapshot.auroraRibbonY;
      this.ribbonWHistory[0] = lerp(this.ribbonWHistory[1]!, snapshot.auroraWingsOpen ? 0.56 : 0.14, 0.22);

      if (this.ribbonMesh) {
        const pos = this.ribbonMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < RIBBON_SEGMENTS; i++) {
          const x = lerp(-1.1, -3.9, i / (RIBBON_SEGMENTS - 1));
          const cy = (this.ribbonYHistory[i]! - 0.5) * 2.5;
          const hw = this.ribbonWHistory[i]!;
          pos.setXYZ(i * 2, x, cy + hw, 0);
          pos.setXYZ(i * 2 + 1, x, cy - hw, 0);
        }
        pos.needsUpdate = true;
        const colHex =
          snapshot.combo >= 10
            ? 0xfde047
            : snapshot.combo >= 6
              ? 0xe879f9
              : snapshot.auroraWingsOpen
                ? 0x22d3ee
                : 0x2dd4bf;
        (this.ribbonMesh.material as THREE.MeshBasicMaterial).color.setHex(colHex);
      }

      if (this.auroraStarMesh) {
        let sIdx = 0;
        for (const s of snapshot.auroraStars) {
          if (sIdx >= MAX_AURORA_STARS) break;
          this.dummy.position.set(lerp(-1.1, 3.6, s.progress), (s.y - 0.5) * 2.5, 0);
          this.dummy.rotation.set(timeSec * 2 + s.id, timeSec * 1.5, 0);
          this.dummy.scale.setScalar(s.isWingLane ? 1.1 : 0.9);
          this.dummy.updateMatrix();
          this.auroraStarMesh.setMatrixAt(sIdx, this.dummy.matrix);
          this.tmpColor.setHex(s.isWingLane ? 0xe879f9 : 0xfde047);
          this.auroraStarMesh.setColorAt(sIdx, this.tmpColor);
          sIdx += 1;
        }
        for (let i = sIdx; i < MAX_AURORA_STARS; i++) {
          this.dummy.scale.setScalar(0);
          this.dummy.updateMatrix();
          this.auroraStarMesh.setMatrixAt(i, this.dummy.matrix);
        }
        this.auroraStarMesh.instanceMatrix.needsUpdate = true;
        if (this.auroraStarMesh.instanceColor) this.auroraStarMesh.instanceColor.needsUpdate = true;
      }
    }

    this.updateParticlesAndStars(dtSec, Boolean(snapshot?.aeroBoostActive));
    this.renderer.render(this.scene, this.camera);
  }

  private handleResize(): void {
    if (!this.renderer || !this.camera) return;
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  public dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.scene?.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    this.renderer?.dispose();
    this.renderer = null;
    this.scene = null;
    this.camera = null;
  }
}
