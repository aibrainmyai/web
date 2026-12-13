import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { hologram, personaPalettes, type HoloState } from "@myai/design-tokens";
import type { AvatarConfig } from "@/lib/avatars";

/**
 * Three.js hologram assistant on a projection podium.
 *
 * States drive light colour and behaviour. Colours come from the selected persona's palette
 * (design tokens, setPalette); each state is a shade of that persona's accent:
 *   idle / listening  pale and light tones, breathing, blinking, eye contact
 *   thinking          hue-shifted tone, thoughtful head movement, rings and particles speed up, scan rings
 *   speaking          full accent, lip sync, nodding and hand gestures, floor light waves
 *
 * Each avatar loads a photorealistic rigged model when one is present (see lib/avatars.ts). Real models
 * keep their own PBR materials and get only a faint holographic rim and scanlines, so the face stays
 * clear. Without a model, a built-in hologram figure matching the personality is shown.
 */

export type HoloMode = HoloState;
export type AvatarStatus = { id: string; kind: "model" | "builtin" };

export type HoloScene = {
  setMode: (mode: HoloMode) => void;
  /** Colours for the four states, from the selected persona's palette. */
  setPalette: (states: Record<HoloMode, string>) => void;
  setAvatar: (avatar: AvatarConfig) => void;
  /** Call on each spoken word to drive lip sync. */
  pulseWord: () => void;
  /** Rotate the camera to look from an angle in radians (0 = front, PI = back). */
  viewFrom: (angle: number) => void;
  setAutoRotate: (on: boolean) => void;
  dispose: () => void;
};

function toColors(states: Record<HoloMode, string>): Record<HoloMode, THREE.Color> {
  return {
    idle: new THREE.Color(states.idle),
    listening: new THREE.Color(states.listening),
    thinking: new THREE.Color(states.thinking),
    speaking: new THREE.Color(states.speaking),
  };
}

/** Works for static, skinned and morphing meshes, so the overlay follows an animated avatar. */
const HOLO_VERT = /* glsl */ `
  #include <common>
  #include <morphtarget_pars_vertex>
  #include <skinning_pars_vertex>
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vWorld;
  void main() {
    #include <beginnormal_vertex>
    #include <morphnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <defaultnormal_vertex>
    #include <begin_vertex>
    #include <morphtarget_vertex>
    #include <skinning_vertex>
    vec4 world = modelMatrix * vec4(transformed, 1.0);
    vWorld = world.xyz;
    vec4 mv = viewMatrix * world;
    vView = normalize(-mv.xyz);
    vNormal = normalize(transformedNormal);
    gl_Position = projectionMatrix * mv;
  }
`;

const HOLO_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uIntensity;
  uniform float uBase;
  uniform float uBand;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vWorld;
  void main() {
    float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.2);
    float scan = 0.6 + 0.4 * sin(vWorld.y * 160.0 - uTime * 8.0);
    float band = 1.0 - smoothstep(0.0, 0.035, abs(fract(vWorld.y * 0.45 - uTime * 0.35) - 0.5));
    float flicker = 0.94 + 0.06 * sin(uTime * 41.0) * sin(uTime * 13.0);
    float alpha = (uBase + fres * 0.95) * scan * flicker * uIntensity + band * uBand;
    vec3 col = uColor * (0.55 + fres * 1.3) + uColor * band * 0.8;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  }
`;

type FrameState = {
  t: number;
  dt: number;
  mode: HoloMode;
  since: number;
  yaw: number;
  hx: number;
  hz: number;
  mouthOpen: number;
  lid: number;
  smiling: boolean;
};

type Rig = {
  root: THREE.Object3D;
  update: (s: FrameState) => void;
  dispose: () => void;
};

export function createHoloScene(
  container: HTMLElement,
  onAvatarStatus?: (status: AvatarStatus) => void,
): HoloScene {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Renderer, scene, camera ---------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(hologram.bg, 1);
  container.appendChild(renderer.domElement);
  renderer.domElement.style.display = "block";
  renderer.domElement.style.touchAction = "none";

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(hologram.bg, 0.14);
  // Studio-style image-based lighting so photoreal skin, hair and fabric read correctly.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.55;

  const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60);
  camera.position.set(0, 1.05, 3.9);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.95, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 1.4;
  controls.maxDistance = 5.5;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = 1.65;
  controls.rotateSpeed = 0.7;
  controls.autoRotateSpeed = 0.6;
  controls.update();

  // Shared uniforms: every hologram material reads the same colour and clock.
  let modeColors = toColors(personaPalettes["hang-tuah"].states);
  const uColor = { value: modeColors.idle.clone() };
  const uTime = { value: 0 };
  const sceneDisposables: { dispose: () => void }[] = [pmrem, envTex];

  function holo(intensity = 1, base = 0.14, band = 0.22): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: HOLO_VERT,
      fragmentShader: HOLO_FRAG,
      uniforms: { uColor, uTime, uIntensity: { value: intensity }, uBase: { value: base }, uBand: { value: band } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
  }

  const glowMats: THREE.MeshBasicMaterial[] = [];
  function glow(opacity: number): THREE.MeshBasicMaterial {
    const m = new THREE.MeshBasicMaterial({
      color: uColor.value.clone(),
      transparent: true,
      opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    sceneDisposables.push(m);
    glowMats.push(m);
    return m;
  }

  function sgeo<T extends THREE.BufferGeometry>(g: T): T {
    sceneDisposables.push(g);
    return g;
  }

  // Lights ---------------------------------------------------------------------------------
  scene.add(new THREE.AmbientLight(hologram.ambient, 0.25));
  // Neutral key light keeps faces natural; the mode colour comes from rim, fill and podium lights.
  const key = new THREE.DirectionalLight(hologram.key, 1.6);
  key.position.set(1.2, 2.6, 2.6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -1.2;
  key.shadow.camera.right = 1.2;
  key.shadow.camera.top = 2.2;
  key.shadow.camera.bottom = -0.3;
  key.shadow.bias = -0.0005;
  scene.add(key);
  const fill = new THREE.DirectionalLight(uColor.value.clone(), 0.55);
  fill.position.set(-2, 1.4, 2);
  scene.add(fill);
  const rimL = new THREE.SpotLight(uColor.value.clone(), 18, 6, 0.6, 0.6, 1.5);
  rimL.position.set(-1.4, 2.2, -1.8);
  rimL.target.position.set(0, 1.1, 0);
  scene.add(rimL, rimL.target);
  const rimR = new THREE.SpotLight(uColor.value.clone(), 18, 6, 0.6, 0.6, 1.5);
  rimR.position.set(1.4, 2.2, -1.8);
  rimR.target.position.set(0, 1.1, 0);
  scene.add(rimR, rimR.target);
  const holoLight = new THREE.PointLight(uColor.value.clone(), 4, 3, 1.6);
  holoLight.position.set(0, 0.35, 0.4);
  scene.add(holoLight);

  // Environment ----------------------------------------------------------------------------
  const floorMat = new THREE.MeshStandardMaterial({ color: hologram.floor, metalness: 0.5, roughness: 0.5 });
  sceneDisposables.push(floorMat);
  const floor = new THREE.Mesh(sgeo(new THREE.CircleGeometry(12, 64)), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.14;
  floor.receiveShadow = true;
  scene.add(floor);

  const grid = new THREE.GridHelper(16, 48, hologram.grid, hologram.gridMinor);
  grid.position.y = -0.135;
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.45;
  sceneDisposables.push(grid.geometry, grid.material as THREE.Material);
  scene.add(grid);

  const panelMat = new THREE.MeshStandardMaterial({ color: hologram.wall, metalness: 0.4, roughness: 0.6 });
  sceneDisposables.push(panelMat);
  const panelGeo = sgeo(new THREE.BoxGeometry(1.6, 3.2, 0.06));
  const stripGeo = sgeo(new THREE.PlaneGeometry(1.2, 0.012));
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const panel = new THREE.Mesh(panelGeo, panelMat);
    panel.position.set(Math.sin(a) * 5.5, 1.45, Math.cos(a) * 5.5);
    panel.lookAt(0, 1.45, 0);
    scene.add(panel);
    const strip = new THREE.Mesh(stripGeo, glow(0.2));
    strip.position.copy(panel.position).multiplyScalar(0.985);
    strip.position.y = 2.6;
    strip.lookAt(0, 2.6, 0);
    scene.add(strip);
  }

  // Podium ---------------------------------------------------------------------------------
  const podium = new THREE.Group();
  scene.add(podium);
  const metal = new THREE.MeshStandardMaterial({ color: hologram.metal, metalness: 0.9, roughness: 0.25 });
  sceneDisposables.push(metal);
  const base = new THREE.Mesh(sgeo(new THREE.CylinderGeometry(0.78, 0.86, 0.14, 96)), metal);
  base.position.y = -0.07;
  base.receiveShadow = true;
  podium.add(base);
  const step = new THREE.Mesh(sgeo(new THREE.CylinderGeometry(0.66, 0.7, 0.05, 96)), metal);
  step.position.y = 0.025;
  step.receiveShadow = true;
  podium.add(step);
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: hologram.glass,
    metalness: 0,
    roughness: 0.04,
    transparent: true,
    opacity: 0.22,
    clearcoat: 1,
    ior: 1.5,
  });
  sceneDisposables.push(glassMat);
  const glass = new THREE.Mesh(sgeo(new THREE.CylinderGeometry(0.6, 0.6, 0.018, 96)), glassMat);
  glass.position.y = 0.06;
  podium.add(glass);

  const rings: THREE.Mesh[] = [];
  for (const [r, w, y] of [
    [0.82, 0.007, 0.0],
    [0.68, 0.005, 0.072],
    [0.5, 0.0035, 0.072],
    [0.32, 0.0035, 0.072],
  ] as const) {
    const ring = new THREE.Mesh(sgeo(new THREE.TorusGeometry(r, w, 8, 160)), glow(0.7));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    podium.add(ring);
    rings.push(ring);
  }

  function tickRing(radius: number, count: number, y: number): THREE.Group {
    const g = new THREE.Group();
    const tick = sgeo(new THREE.BoxGeometry(0.05, 0.004, 0.012));
    const mat = glow(0.8);
    for (let i = 0; i < count; i++) {
      if (i % 6 === 5) continue;
      const a = (i / count) * Math.PI * 2;
      const m = new THREE.Mesh(tick, mat);
      m.position.set(Math.cos(a) * radius, y, Math.sin(a) * radius);
      m.rotation.y = -a + Math.PI / 2;
      g.add(m);
    }
    podium.add(g);
    return g;
  }
  const tickA = tickRing(0.6, 72, 0.075);
  const tickB = tickRing(0.42, 48, 0.076);

  // Elegant rings orbiting above the podium; they speed up while thinking.
  const orbitRings = [0, 1].map((i) => {
    const m = new THREE.Mesh(sgeo(new THREE.TorusGeometry(0.72 + i * 0.08, 0.003, 6, 160)), glow(0.35));
    m.position.y = 0.18 + i * 0.05;
    scene.add(m);
    return m;
  });

  const beamMat = new THREE.ShaderMaterial({
    uniforms: { uColor, uTime },
    vertexShader: /* glsl */ `
      varying float vY;
      void main() { vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uTime; varying float vY;
      void main() {
        float a = (1.0 - vY) * 0.07 * (0.85 + 0.15 * sin(uTime * 3.0 + vY * 12.0));
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  sceneDisposables.push(beamMat);
  const beam = new THREE.Mesh(sgeo(new THREE.CylinderGeometry(0.44, 0.56, 2.1, 64, 1, true)), beamMat);
  beam.position.y = 1.1;
  scene.add(beam);

  // Fine particles -------------------------------------------------------------------------
  const PARTICLES = 700;
  const pPos = new Float32Array(PARTICLES * 3);
  const pSeed = new Float32Array(PARTICLES * 3); // angle, radius, speed
  for (let i = 0; i < PARTICLES; i++) {
    pSeed[i * 3] = Math.random() * Math.PI * 2;
    pSeed[i * 3 + 1] = 0.34 + Math.random() * 0.6;
    pSeed[i * 3 + 2] = 0.4 + Math.random() * 0.9;
    pPos[i * 3 + 1] = Math.random() * 2.2;
  }
  const pGeo = sgeo(new THREE.BufferGeometry());
  const pPosAttr = new THREE.BufferAttribute(pPos, 3);
  pGeo.setAttribute("position", pPosAttr);
  const pMat = new THREE.PointsMaterial({
    color: uColor.value.clone(),
    size: 0.012,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  sceneDisposables.push(pMat);
  scene.add(new THREE.Points(pGeo, pMat));

  const scanRings = [0, 1].map(() => {
    const m = new THREE.Mesh(sgeo(new THREE.TorusGeometry(0.36, 0.004, 8, 128)), glow(0));
    m.rotation.x = Math.PI / 2;
    scene.add(m);
    return m;
  });

  const waves = [0, 1, 2].map(() => {
    const m = new THREE.Mesh(sgeo(new THREE.RingGeometry(0.97, 1, 128)), glow(0));
    m.rotation.x = -Math.PI / 2;
    m.position.y = -0.12;
    scene.add(m);
    return m;
  });

  // Built-in hologram figure ---------------------------------------------------------------
  function buildFigure(avatar: AvatarConfig): Rig {
    const owned: { dispose: () => void }[] = [];
    const geo = <T extends THREE.BufferGeometry>(g: T): T => (owned.push(g), g);
    const mat = (i: number) => {
      const m = holo(i);
      owned.push(m);
      return m;
    };
    const male = avatar.gender === "male";
    const funky = avatar.style === "funky";
    const H = male ? 1.06 : 1; // overall height factor

    const root = new THREE.Group();
    root.position.y = 0.075;
    const body = mat(0.9);
    const skin = mat(1.0);
    const hairMat = mat(0.7);
    const bright = mat(2.0);

    const lathe = (pts: [number, number][]) =>
      geo(new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y * H)), 64));

    const torso = new THREE.Group();
    root.add(torso);
    const occluder = new THREE.MeshBasicMaterial({ colorWrite: false });
    owned.push(occluder);
    const addSolid = (mesh: THREE.Mesh, parent: THREE.Object3D, shrink = 0.9, shrinkY = 1) => {
      parent.add(mesh);
      // Depth-only inner shell hides features on the far side of the figure.
      const mask = new THREE.Mesh(mesh.geometry, occluder);
      mask.position.copy(mesh.position);
      mask.rotation.copy(mesh.rotation);
      // Shrink sideways only: scaling y would slide the shell along the body and poke through the waist.
      mask.scale.set(mesh.scale.x * shrink, mesh.scale.y * shrinkY, mesh.scale.z * shrink);
      mask.renderOrder = -1;
      parent.add(mask);
    };

    // Upper body.
    const upper = male
      ? lathe([
          [0, 0.86],
          [0.165, 0.86],
          [0.17, 1.0],
          [0.172, 1.12],
          [0.188, 1.25],
          [0.2, 1.33],
          [0.17, 1.39],
          [0.07, 1.43],
          [0, 1.43],
        ])
      : lathe([
          [0, 0.9],
          [0.17, 0.9],
          [0.158, 0.98],
          [0.118, 1.08],
          [0.122, 1.16],
          [0.148, 1.25],
          [0.15, 1.3],
          [0.14, 1.36],
          [0.1, 1.405],
          [0.048, 1.43],
          [0, 1.43],
        ]);
    const upperMesh = new THREE.Mesh(upper, body);
    upperMesh.scale.z = 0.7;
    addSolid(upperMesh, torso);

    // Lower body: gown, skirt + legs, or trousers.
    const legGeo = geo(new THREE.CapsuleGeometry(male ? 0.062 : 0.046, (male ? 0.78 : 0.56) * H, 6, 16));
    const shoeGeo = geo(new THREE.BoxGeometry(male ? 0.09 : 0.07, 0.05, male ? 0.2 : 0.17));
    const addLegs = (topY: number) => {
      for (const side of [-1, 1]) {
        const leg = new THREE.Mesh(legGeo, body);
        const len = (male ? 0.78 : 0.56) * H;
        leg.position.set(side * (male ? 0.085 : 0.062), 0.06 + len / 2, 0);
        addSolid(leg, torso, 0.85, 0.97);
        const shoe = new THREE.Mesh(shoeGeo, funky ? bright : body);
        shoe.position.set(side * (male ? 0.085 : 0.062), 0.025, 0.04);
        torso.add(shoe);
      }
      void topY;
    };
    if (!male && !funky) {
      const gown = new THREE.Mesh(
        lathe([
          [0, 0],
          [0.27, 0],
          [0.24, 0.12],
          [0.19, 0.42],
          [0.165, 0.7],
          [0.17, 0.9],
          [0, 0.9],
        ]),
        body,
      );
      gown.scale.z = 0.72;
      addSolid(gown, torso);
      const hem = new THREE.Mesh(geo(new THREE.TorusGeometry(0.255, 0.004, 8, 96)), bright);
      hem.rotation.x = Math.PI / 2;
      hem.position.y = 0.05;
      hem.scale.y = 0.72;
      torso.add(hem);
    } else if (!male && funky) {
      const skirt = new THREE.Mesh(
        lathe([
          [0, 0.62],
          [0.22, 0.62],
          [0.19, 0.76],
          [0.17, 0.9],
          [0, 0.9],
        ]),
        body,
      );
      skirt.scale.z = 0.75;
      addSolid(skirt, torso);
      addLegs(0.62);
      // Cropped jacket hem and a bold stripe.
      const crop = new THREE.Mesh(geo(new THREE.TorusGeometry(0.135, 0.006, 8, 64)), bright);
      crop.rotation.x = Math.PI / 2;
      crop.position.y = 1.15;
      crop.scale.y = 0.7;
      torso.add(crop);
    } else {
      addLegs(0.9);
      const beltR = new THREE.Mesh(geo(new THREE.TorusGeometry(0.166, 0.006, 8, 64)), bright);
      beltR.rotation.x = Math.PI / 2;
      beltR.position.y = 0.9 * H;
      beltR.scale.y = 0.7;
      torso.add(beltR);
    }

    // Outfit details.
    const frontZ = (male ? 0.19 : 0.148) * 0.7;
    if (!funky) {
      const collar = new THREE.Mesh(geo(new THREE.TorusGeometry(male ? 0.068 : 0.058, 0.008, 8, 48)), bright);
      collar.rotation.x = Math.PI / 2;
      collar.position.y = 1.43 * H;
      collar.scale.y = 0.8;
      torso.add(collar);
      if (male) {
        const tie = new THREE.Mesh(geo(new THREE.BoxGeometry(0.03, 0.3, 0.006)), bright);
        tie.position.set(0, 1.27 * H, frontZ + 0.004);
        torso.add(tie);
        for (const side of [-1, 1]) {
          const lapel = new THREE.Mesh(geo(new THREE.BoxGeometry(0.008, 0.26, 0.006)), bright);
          lapel.position.set(side * 0.055, 1.28 * H, frontZ);
          lapel.rotation.z = side * 0.32;
          torso.add(lapel);
        }
      } else {
        const belt = new THREE.Mesh(geo(new THREE.TorusGeometry(0.12, 0.006, 8, 64)), bright);
        belt.rotation.x = Math.PI / 2;
        belt.position.y = 1.08;
        belt.scale.y = 0.72;
        torso.add(belt);
        const seam = new THREE.Mesh(geo(new THREE.BoxGeometry(0.006, 1.0, 0.004)), bright);
        seam.position.set(0, 0.58, 0.134);
        seam.rotation.x = -0.04;
        torso.add(seam);
      }
    } else {
      // Streetwear: hood or chain, zip line.
      if (male) {
        const hood = new THREE.Mesh(geo(new THREE.TorusGeometry(0.1, 0.03, 10, 32)), body);
        hood.rotation.x = Math.PI / 2 - 0.3;
        hood.position.set(0, 1.42 * H, -0.04);
        torso.add(hood);
      } else {
        const chain = new THREE.Mesh(geo(new THREE.TorusGeometry(0.05, 0.003, 6, 32)), bright);
        chain.rotation.x = Math.PI / 2 + 0.6;
        chain.position.set(0, 1.39, 0.05);
        torso.add(chain);
      }
      const zip = new THREE.Mesh(geo(new THREE.BoxGeometry(0.006, 0.42 * H, 0.004)), bright);
      zip.position.set(0.02, (male ? 1.15 : 1.25) * H, frontZ + 0.002);
      torso.add(zip);
    }

    // Neck and head.
    const shoulderY = (male ? 1.37 : 1.37) * H;
    const neck = new THREE.Mesh(geo(new THREE.CylinderGeometry(male ? 0.045 : 0.036, male ? 0.05 : 0.042, 0.11, 24)), skin);
    neck.position.y = 1.47 * H;
    torso.add(neck);

    const head = new THREE.Group();
    head.position.y = 1.52 * H;
    torso.add(head);
    const face = new THREE.Mesh(geo(new THREE.SphereGeometry(0.1, 48, 32)), skin);
    face.position.y = 0.085;
    face.scale.set(male ? 0.86 : 0.82, 1.08, 0.92);
    addSolid(face, head, 0.85, 0.94);
    const jaw = new THREE.Mesh(geo(new THREE.SphereGeometry(0.07, 32, 16)), skin);
    jaw.position.set(0, 0.035, 0.018);
    jaw.scale.set(male ? 1.02 : 0.9, male ? 0.9 : 0.85, 0.95);
    head.add(jaw);
    const nose = new THREE.Mesh(geo(new THREE.ConeGeometry(0.011, 0.03, 12)), skin);
    nose.position.set(0, 0.075, 0.093);
    nose.rotation.x = 0.35;
    head.add(nose);

    const eyes: THREE.Mesh[] = [];
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(geo(new THREE.SphereGeometry(0.0105, 16, 12)), bright);
      eye.position.set(side * 0.032, 0.098, 0.081);
      eye.scale.set(1.35, 0.75, 0.5);
      head.add(eye);
      eyes.push(eye);
      const brow = new THREE.Mesh(geo(new THREE.BoxGeometry(0.03, male ? 0.005 : 0.0035, 0.004)), hairMat);
      brow.position.set(side * 0.033, 0.119, 0.084);
      brow.rotation.z = side * (male ? -0.04 : -0.12);
      head.add(brow);
    }
    const mouth = new THREE.Mesh(geo(new THREE.SphereGeometry(0.014, 24, 12)), bright);
    mouth.position.set(0, 0.04, 0.084);
    mouth.scale.set(1.5, 0.15, 0.4);
    head.add(mouth);
    const smile = new THREE.Mesh(geo(new THREE.TorusGeometry(0.02, 0.0018, 6, 24, Math.PI * 0.6)), bright);
    smile.position.set(0, 0.06, 0.083);
    smile.rotation.z = Math.PI * 1.2;
    head.add(smile);

    // Hair.
    const capGeo = (len: number) => geo(new THREE.SphereGeometry(0.108, 48, 24, 0, Math.PI * 2, 0, Math.PI * len));
    if (!male) {
      const cap = new THREE.Mesh(capGeo(0.55), hairMat);
      cap.position.set(0, 0.093, -0.006);
      cap.scale.set(0.9, 1.08, 1.0);
      cap.rotation.x = -0.22;
      head.add(cap);
      if (!funky) {
        const back = new THREE.Mesh(
          geo(new THREE.CylinderGeometry(0.094, 0.15, 0.52, 40, 6, true, Math.PI * 0.62, Math.PI * 0.76)),
          hairMat,
        );
        back.position.set(0, -0.15, -0.035);
        head.add(back);
        for (const side of [-1, 1]) {
          const strand = new THREE.Mesh(geo(new THREE.CapsuleGeometry(0.018, 0.3, 4, 12)), hairMat);
          strand.position.set(side * 0.085, -0.06, 0.02);
          strand.rotation.z = side * 0.08;
          head.add(strand);
        }
      } else {
        // High ponytail and a side-swept fringe.
        const tie = new THREE.Mesh(geo(new THREE.TorusGeometry(0.018, 0.005, 6, 16)), bright);
        tie.position.set(0, 0.19, -0.07);
        tie.rotation.x = 0.9;
        head.add(tie);
        const tail = new THREE.Mesh(geo(new THREE.CapsuleGeometry(0.028, 0.26, 4, 12)), hairMat);
        tail.position.set(0, 0.08, -0.13);
        tail.rotation.x = -0.35;
        head.add(tail);
        const fringe = new THREE.Mesh(geo(new THREE.CapsuleGeometry(0.02, 0.09, 4, 12)), hairMat);
        fringe.position.set(0.045, 0.15, 0.07);
        fringe.rotation.z = 1.1;
        head.add(fringe);
      }
    } else if (!funky) {
      const cap = new THREE.Mesh(capGeo(0.42), hairMat);
      cap.position.set(0, 0.1, -0.01);
      cap.scale.set(0.94, 1.0, 1.0);
      cap.rotation.x = -0.3;
      head.add(cap);
    } else {
      // Cap worn backwards over short hair.
      const crown = new THREE.Mesh(
        geo(new THREE.SphereGeometry(0.112, 40, 20, 0, Math.PI * 2, 0, Math.PI * 0.45)),
        body,
      );
      crown.position.set(0, 0.105, 0);
      crown.scale.set(0.92, 0.95, 1.0);
      head.add(crown);
      const brim = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.07, 0.07, 0.006, 32, 1, false, 0, Math.PI)), bright);
      brim.position.set(0, 0.15, -0.09);
      brim.rotation.y = Math.PI / 2;
      brim.scale.set(1, 1, 0.6);
      head.add(brim);
    }

    // Arms.
    type Arm = { shoulder: THREE.Group; elbow: THREE.Group };
    const sx = male ? 0.205 : 0.165;
    const makeArm = (side: 1 | -1): Arm => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * sx, shoulderY, 0);
      torso.add(shoulder);
      const plate = new THREE.Mesh(geo(new THREE.SphereGeometry(male ? 0.06 : 0.05, 20, 12)), body);
      plate.scale.set(1, 0.8, 0.9);
      shoulder.add(plate);
      const upperArm = new THREE.Mesh(geo(new THREE.CapsuleGeometry(male ? 0.042 : 0.034, 0.22 * H, 6, 16)), body);
      upperArm.position.y = -0.14 * H;
      shoulder.add(upperArm);
      const elbow = new THREE.Group();
      elbow.position.y = -0.28 * H;
      shoulder.add(elbow);
      const fore = new THREE.Mesh(geo(new THREE.CapsuleGeometry(male ? 0.035 : 0.028, 0.2 * H, 6, 16)), body);
      fore.position.y = -0.125 * H;
      elbow.add(fore);
      const cuff = new THREE.Mesh(geo(new THREE.TorusGeometry(male ? 0.037 : 0.03, 0.004, 6, 24)), bright);
      cuff.rotation.x = Math.PI / 2;
      cuff.position.y = -0.22 * H;
      elbow.add(cuff);
      const hand = new THREE.Mesh(geo(new THREE.SphereGeometry(male ? 0.038 : 0.033, 20, 12)), skin);
      hand.position.y = -0.27 * H;
      hand.scale.set(0.75, 1.25, 0.45);
      elbow.add(hand);
      return { shoulder, elbow };
    };
    const armL = makeArm(-1);
    const armR = makeArm(1);

    function poseArm(arm: Arm, side: 1 | -1, s: FrameState) {
      const { t, dt, mode } = s;
      let rx = -0.1, rz = side * 0.12, ry = 0, ex = -0.25;
      if (mode === "thinking" && side === 1) {
        rx = -1.05;
        rz = 0.42;
        ry = -0.35;
        ex = -2.05;
      } else if (mode === "thinking") {
        rx = -0.45;
        rz = -0.1;
        ry = 0.5;
        ex = -1.3;
      } else if (mode === "speaking") {
        const phase = side === 1 ? 0 : 1.7;
        rx = -0.42 - 0.16 * Math.sin(t * 2.1 + phase);
        rz = side * (0.3 + 0.08 * Math.sin(t * 1.6 + phase));
        ex = -0.9 - 0.28 * Math.sin(t * 2.7 + phase);
        ry = side * -0.2;
      } else if (mode === "listening") {
        rx = -0.18;
        ex = -0.45;
      }
      arm.shoulder.rotation.x = ease(arm.shoulder.rotation.x, rx, 5, dt);
      arm.shoulder.rotation.z = ease(arm.shoulder.rotation.z, rz, 5, dt);
      arm.shoulder.rotation.y = ease(arm.shoulder.rotation.y, ry, 5, dt);
      arm.elbow.rotation.x = ease(arm.elbow.rotation.x, ex, 6, dt);
    }

    return {
      root,
      update(s) {
        head.rotation.x = ease(head.rotation.x, s.hx, 5, s.dt);
        head.rotation.z = ease(head.rotation.z, s.hz, 4, s.dt);
        head.rotation.y = ease(head.rotation.y, s.yaw, 4, s.dt);
        torso.rotation.y = ease(torso.rotation.y, s.yaw * 0.2, 2, s.dt);
        const breathe = Math.sin(s.t * 1.6);
        torso.scale.set(1 + breathe * 0.005, 1 + breathe * 0.003, 1 + breathe * 0.008);
        root.position.y = 0.075 + Math.sin(s.t * 0.9) * 0.006;
        poseArm(armL, -1, s);
        poseArm(armR, 1, s);
        mouth.scale.y = 0.15 + s.mouthOpen * 1.1;
        mouth.scale.x = 1.5 - s.mouthOpen * 0.35;
        smile.scale.setScalar(ease(smile.scale.x, s.smiling ? 1.15 : 0.85, 4, s.dt));
        for (const e of eyes) e.scale.y = 0.75 * Math.max(0.08, Math.min(1, s.lid));
      },
      dispose() {
        for (const d of owned) d.dispose();
      },
    };
  }

  // Photorealistic model -------------------------------------------------------------------
  type Morph = { mesh: THREE.Mesh; index: number };

  function buildModelRig(gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }): Rig {
    const root = gltf.scene;
    const owned: { dispose: () => void }[] = [];
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = 1.72 / (size.y || 1);
    root.scale.setScalar(scale);
    root.position.set(-center.x * scale, 0.075 - box.min.y * scale, -center.z * scale);

    const jaw: Morph[] = [];
    const visemes: Morph[] = [];
    const blink: Morph[] = [];
    const smile: Morph[] = [];
    let headBone: THREE.Object3D | null = null;
    let neckBone: THREE.Object3D | null = null;
    const meshes: THREE.Mesh[] = [];

    root.traverse((o) => {
      if (!headBone && /(^|[:_])head$/i.test(o.name)) headBone = o;
      if (!neckBone && /(^|[:_])neck$/i.test(o.name)) neckBone = o;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) meshes.push(mesh);
    });

    // Faint holographic rim over the real materials: the face and body stay photographic.
    const overlay = holo(0.45, 0.0, 0.05);
    owned.push(overlay);
    for (const mesh of meshes) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const dict = mesh.morphTargetDictionary;
      if (dict) {
        for (const [name, index] of Object.entries(dict)) {
          if (/^(jawopen|mouthopen)$/i.test(name)) jaw.push({ mesh, index });
          else if (/^viseme_(aa|e|i|o|u|oh|ou)$/i.test(name)) visemes.push({ mesh, index });
          else if (/^eyeblink(_?(left|right|l|r))?$/i.test(name)) blink.push({ mesh, index });
          else if (/^mouthsmile(_?(left|right|l|r))?$/i.test(name)) smile.push({ mesh, index });
        }
      }
      const skinned = mesh as THREE.SkinnedMesh;
      let layer: THREE.Mesh;
      if (skinned.isSkinnedMesh) {
        const s = new THREE.SkinnedMesh(mesh.geometry, overlay);
        s.bind(skinned.skeleton, skinned.bindMatrix);
        layer = s;
      } else {
        layer = new THREE.Mesh(mesh.geometry, overlay);
      }
      if (mesh.morphTargetInfluences) {
        // Same array object, so the overlay follows every facial expression.
        layer.morphTargetInfluences = mesh.morphTargetInfluences;
        layer.morphTargetDictionary = mesh.morphTargetDictionary;
      }
      layer.position.copy(mesh.position);
      layer.quaternion.copy(mesh.quaternion);
      layer.scale.copy(mesh.scale);
      layer.renderOrder = 2;
      layer.frustumCulled = false;
      mesh.parent?.add(layer);
    }

    // Body language comes from the model's own clips when it has them.
    const mixer = new THREE.AnimationMixer(root);
    const clip = (re: RegExp) => gltf.animations.find((c) => re.test(c.name));
    const idleClip = clip(/idle|breath|stand/i) ?? gltf.animations[0];
    const clips: Partial<Record<HoloMode, THREE.AnimationClip>> = {
      idle: idleClip,
      listening: clip(/listen/i) ?? idleClip,
      thinking: clip(/think|ponder/i) ?? idleClip,
      speaking: clip(/talk|speak|explain|gesture/i) ?? idleClip,
    };
    const headAnimated = Boolean(
      headBone &&
        gltf.animations.some((c) => c.tracks.some((tr) => tr.name.startsWith(`${(headBone as THREE.Object3D).name}.`))),
    );
    const headRest = (headBone as THREE.Object3D | null)?.quaternion.clone() ?? new THREE.Quaternion();
    let active: THREE.AnimationAction | null = null;
    let activeMode: HoloMode | null = null;
    const offset = new THREE.Quaternion();
    const euler = new THREE.Euler();
    let yaw = 0, hx = 0, hz = 0;

    const setMorph = (list: Morph[], v: number) => {
      for (const { mesh, index } of list) if (mesh.morphTargetInfluences) mesh.morphTargetInfluences[index] = v;
    };

    return {
      root,
      update(s) {
        if (s.mode !== activeMode) {
          activeMode = s.mode;
          const next = clips[s.mode];
          if (next) {
            const action = mixer.clipAction(next);
            if (action !== active) {
              action.reset().fadeIn(0.5).play();
              active?.fadeOut(0.5);
              active = action;
            }
          }
        }
        mixer.update(s.dt);

        // Eye contact and thoughtful / nodding head motion layered on top of the clip.
        yaw = ease(yaw, s.yaw * 0.85, 4, s.dt);
        hx = ease(hx, s.hx, 5, s.dt);
        hz = ease(hz, s.hz, 4, s.dt);
        const hb = headBone as THREE.Object3D | null;
        if (hb) {
          offset.setFromEuler(euler.set(hx, yaw, hz));
          if (!headAnimated) hb.quaternion.copy(headRest);
          hb.quaternion.multiply(offset);
        }

        // Lip sync: jaw plus cycling vowel shapes for natural articulation.
        setMorph(jaw, s.mouthOpen * 0.7);
        if (visemes.length) {
          const shapes = new Set(visemes.map((v) => v.index));
          const n = shapes.size;
          const pick = Math.floor(s.t * 9) % Math.max(1, n);
          let i = 0;
          for (const idx of shapes) {
            const on = i === pick ? s.mouthOpen : 0;
            for (const v of visemes) if (v.index === idx) setMorph([v], on * 0.8);
            i++;
          }
        }
        setMorph(blink, 1 - Math.min(1, s.lid));
        setMorph(smile, s.smiling ? 0.3 : 0.05);
      },
      dispose() {
        mixer.stopAllAction();
        for (const d of owned) d.dispose();
        root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.geometry.dispose();
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mt of mats) {
            if (mt === overlay) continue;
            for (const v of Object.values(mt)) if (v instanceof THREE.Texture) v.dispose();
            mt.dispose();
          }
        });
      },
    };
  }

  // Avatar switching -----------------------------------------------------------------------
  let rig: Rig | null = null;
  let loadToken = 0;
  const loader = new GLTFLoader();

  function mount(next: Rig) {
    if (rig) {
      scene.remove(rig.root);
      rig.dispose();
    }
    rig = next;
    scene.add(next.root);
  }

  function setAvatar(avatar: AvatarConfig) {
    const token = ++loadToken;
    mount(buildFigure(avatar));
    onAvatarStatus?.({ id: avatar.id, kind: "builtin" });
    fetch(avatar.modelUrl, { method: "HEAD" })
      .then((r) => {
        const type = r.headers.get("content-type") ?? "";
        if (!r.ok || /text\/html/i.test(type) || token !== loadToken || disposed) return;
        loader.load(
          avatar.modelUrl,
          (gltf) => {
            if (token !== loadToken || disposed) return;
            mount(buildModelRig(gltf));
            onAvatarStatus?.({ id: avatar.id, kind: "model" });
          },
          undefined,
          () => {
            /* broken file: keep the built-in figure */
          },
        );
      })
      .catch(() => {
        /* offline or missing: keep the built-in figure */
      });
  }

  // State ----------------------------------------------------------------------------------
  let mode: HoloMode = "idle";
  let modeSince = 0;
  let wordPulse = 0;
  let mouthOpen = 0;
  let nextBlink = 2;
  let blinkT = -1;
  let viewTarget: number | null = null;
  let disposed = false;
  const clock = new THREE.Clock();
  const tmp = new THREE.Vector3();
  const targetColor = modeColors.idle.clone();

  function ease(cur: number, target: number, k: number, dt: number) {
    return cur + (target - cur) * (1 - Math.exp(-k * dt));
  }

  // Render loop ----------------------------------------------------------------------------
  function frame() {
    if (disposed) return;
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    uTime.value = t;
    const since = t - modeSince;

    // Smooth colour transition between states.
    uColor.value.lerp(targetColor, 1 - Math.exp(-3.5 * dt));
    for (const m of glowMats) m.color.copy(uColor.value);
    pMat.color.copy(uColor.value);
    holoLight.color.copy(uColor.value);
    fill.color.copy(uColor.value);
    rimL.color.copy(uColor.value);
    rimR.color.copy(uColor.value);
    const lit = mode === "thinking" ? 1.15 + Math.sin(t * 4) * 0.1 : mode === "speaking" ? 1.2 : 0.85;
    rimL.intensity = rimR.intensity = 18 * lit;
    holoLight.intensity = 4 * lit;

    if (viewTarget !== null) {
      const offset = tmp.copy(camera.position).sub(controls.target);
      const cur = Math.atan2(offset.x, offset.z);
      let delta = viewTarget - cur;
      delta = Math.atan2(Math.sin(delta), Math.cos(delta));
      if (Math.abs(delta) < 0.005) viewTarget = null;
      else {
        offset.applyAxisAngle(THREE.Object3D.DEFAULT_UP, delta * (1 - Math.exp(-5 * dt)));
        camera.position.copy(controls.target).add(offset);
      }
    }
    controls.update();

    const spin = mode === "thinking" ? 1.8 : mode === "speaking" ? 0.9 : 0.4;
    tickA.rotation.y += dt * 0.35 * spin;
    tickB.rotation.y -= dt * 0.55 * spin;
    orbitRings.forEach((r, i) => {
      r.rotation.x = Math.PI / 2 + Math.sin(t * 0.6 + i) * 0.12;
      r.rotation.z += dt * (i ? -0.3 : 0.4) * spin;
      (r.material as THREE.MeshBasicMaterial).opacity = ease(
        (r.material as THREE.MeshBasicMaterial).opacity,
        mode === "thinking" ? 0.75 : 0.3,
        3,
        dt,
      );
    });
    rings.forEach((r, i) => {
      (r.material as THREE.MeshBasicMaterial).opacity = 0.5 + 0.3 * Math.sin(t * (1.5 + i * 0.7) + i);
    });

    const pSpeed = reduceMotion ? 0.2 : mode === "thinking" ? 2.2 : mode === "speaking" ? 1.1 : 0.5;
    const pull = mode === "thinking" ? 0.8 : 1;
    for (let i = 0; i < PARTICLES; i++) {
      const s = pSeed[i * 3 + 2]!;
      const angle = pSeed[i * 3]! + dt * 0.35 * s * pSpeed;
      pSeed[i * 3] = angle;
      let y = pPos[i * 3 + 1]! + dt * 0.12 * s * pSpeed;
      if (y > 2.3) y = 0.05;
      const r = pSeed[i * 3 + 1]! * pull * (1 - y * 0.12);
      pPos[i * 3] = Math.cos(angle) * r;
      pPos[i * 3 + 1] = y;
      pPos[i * 3 + 2] = Math.sin(angle) * r;
    }
    pPosAttr.needsUpdate = true;

    scanRings.forEach((ring, i) => {
      const m = ring.material as THREE.MeshBasicMaterial;
      m.opacity = ease(m.opacity, mode === "thinking" ? 0.6 : 0, 6, dt);
      const p = (Math.sin(t * 1.2 + i * Math.PI) + 1) / 2;
      ring.position.y = 0.15 + p * 1.65;
      ring.scale.setScalar(Math.max(0.55, 1 - Math.abs(ring.position.y - 1.2) * 0.22));
    });

    waves.forEach((w, i) => {
      const p = (t * 0.6 + i / waves.length) % 1;
      w.scale.setScalar(0.8 + p * 2.6);
      const m = w.material as THREE.MeshBasicMaterial;
      m.opacity = ease(m.opacity, mode === "speaking" ? (1 - p) * 0.5 : 0, 8, dt);
    });

    // Eye contact within a natural range; looks ahead when viewed from behind.
    const camAngle = Math.atan2(camera.position.x, camera.position.z);
    const facingAway = Math.abs(camAngle) > 1.9;
    const yaw = facingAway ? 0 : THREE.MathUtils.clamp(camAngle, -0.75, 0.75);

    let hx = 0, hz = 0;
    if (mode === "thinking") {
      hx = -0.12 + 0.03 * Math.sin(t * 1.3);
      hz = 0.12 + 0.03 * Math.sin(t * 0.8);
    } else if (mode === "speaking") {
      hx = 0.045 * Math.sin(t * 3.4) + 0.025 * Math.sin(t * 7.1);
      hz = 0.035 * Math.sin(t * 1.2);
    } else if (mode === "listening") {
      hz = -0.09;
      hx = 0.04;
    } else {
      hx = 0.02 * Math.sin(t * 0.7);
      hz = 0.02 * Math.sin(t * 0.5);
    }

    wordPulse = Math.max(0, wordPulse - dt * 5);
    let mouthTarget = 0;
    if (mode === "speaking") {
      const syllable = Math.abs(Math.sin(t * 13.5)) * (0.55 + 0.45 * Math.sin(t * 4.7));
      mouthTarget = Math.min(1, 0.12 + syllable * 0.55 + wordPulse * 0.6);
    }
    mouthOpen = ease(mouthOpen, mouthTarget, 22, dt);
    const smiling = mode === "idle" || mode === "listening" || (mode === "speaking" && since < 0.8);

    if (t > nextBlink && blinkT < 0) blinkT = 0;
    let lid = 1;
    if (blinkT >= 0) {
      blinkT += dt;
      lid = Math.abs(1 - blinkT / 0.08);
      if (blinkT > 0.16) {
        blinkT = -1;
        nextBlink = t + 2 + Math.random() * 3.5;
        lid = 1;
      }
    }

    rig?.update({ t, dt, mode, since, yaw, hx, hz, mouthOpen, lid, smiling });

    renderer.render(scene, camera);
    raf = requestAnimationFrame(frame);
  }

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    camera.aspect = w / h;
    camera.fov = w / h < 0.8 ? 40 : 32;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  let raf = requestAnimationFrame(frame);

  return {
    setMode(next) {
      if (next === mode) return;
      mode = next;
      modeSince = clock.elapsedTime;
      targetColor.copy(modeColors[next]);
    },
    setPalette(states) {
      modeColors = toColors(states);
      targetColor.copy(modeColors[mode]);
    },
    setAvatar,
    pulseWord() {
      wordPulse = 1;
    },
    viewFrom(angle) {
      controls.autoRotate = false;
      viewTarget = angle;
    },
    setAutoRotate(on) {
      controls.autoRotate = on && !reduceMotion;
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      if (rig) {
        scene.remove(rig.root);
        rig.dispose();
      }
      for (const d of sceneDisposables) d.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
