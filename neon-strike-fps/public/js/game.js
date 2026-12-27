import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

export class FPSGame {
  constructor(canvas, sound, callbacks) {
    this.canvas = canvas;
    this.sound = sound;
    this.cb = callbacks;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 400);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));

    // Post-processing UnrealBloomPass nhẹ
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.35, 0.4, 0.82);
    this.composer.addPass(this.bloomPass);

    // Ánh sáng
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    const dirLight = new THREE.DirectionalLight(0x00f3ff, 1.2);
    dirLight.position.set(30, 50, 20);
    this.scene.add(dirLight);

    // Nhóm vũ khí gắn vào camera (Weapon Bobbing / Sway / Recoil)
    this.scene.add(this.camera);
    this.weaponGroup = new THREE.Group();
    this.weaponGroup.position.set(0.32, -0.28, -0.55);
    this.camera.add(this.weaponGroup);
    this.buildViewModel(0x00f3ff);

    // Trạng thái game
    this.active = false;
    this.locked = false;
    this.physics = { moveSpeed: 12.5, slideSpeed: 21, jumpForce: 10.5, gravity: 26 };
    this.weapons = {};
    this.currentWeaponId = 'ar';
    this.ammo = 30;
    this.reloading = false;
    this.lastShot = 0;
    this.isAds = false;
    this.baseFov = 75;
    this.sens = 2.0;

    // Quyền năng Admin cục bộ
    this.godMode = false;
    this.infiniteAmmo = false;
    this.flyMode = false;

    // Vật lý người chơi
    this.pos = new THREE.Vector3(0, 2, 0);
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.onGround = false;
    this.isSliding = false;
    this.keys = {};
    this.mouseDown = false;
    this.stepTimer = 0;
    this.shake = 0;
    this.recoilOffset = 0;

    // Map & Thực thể
    this.mapGroup = new THREE.Group();
    this.scene.add(this.mapGroup);
    this.mapBlocks = [];
    this.remotePlayers = new Map();
    this.tracers = [];
    this.particles = [];

    this.bindEvents();
    this.clock = new THREE.Clock();
    this.animate();
  }

  buildViewModel(color) {
    while (this.weaponGroup.children.length) this.weaponGroup.remove(this.weaponGroup.children[0]);
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.14, 0.52),
      new THREE.MeshStandardMaterial({ color: 0x1a2038, metalness: 0.7, roughness: 0.2 })
    );
    const neonStrip = new THREE.Mesh(
      new THREE.BoxGeometry(0.118, 0.025, 0.44),
      new THREE.MeshBasicMaterial({ color })
    );
    neonStrip.position.y = 0.05;
    this.weaponGroup.add(body, neonStrip);
  }

  loadMap(mapData) {
    while (this.mapGroup.children.length) this.mapGroup.remove(this.mapGroup.children[0]);
    this.mapBlocks = mapData.blocks || [];
    this.scene.background = new THREE.Color(mapData.skyColor || 0x060814);
    this.scene.fog = new THREE.FogExp2(mapData.fogColor || 0x0a0d22, 0.012);

    for (const b of this.mapBlocks) {
      const geo = new THREE.BoxGeometry(b.w, b.h, b.d);
      const mat = new THREE.MeshStandardMaterial({ color: b.color, roughness: 0.55, metalness: 0.25 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(b.x, b.y, b.z);
      this.mapGroup.add(mesh);

      const edges = new THREE.EdgesGeometry(geo);
      const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: b.neon || 0x00f3ff }));
      line.position.copy(mesh.position);
      this.mapGroup.add(line);
    }
  }

  setWeapon(id) {
    if (!this.weapons[id]) return;
    this.currentWeaponId = id;
    this.ammo = this.weapons[id].magSize;
    this.reloading = false;
    this.buildViewModel(this.weapons[id].color || 0x00f3ff);
    this.cb.onHudUpdate(this.weapons[id].name, this.ammo, this.weapons[id].magSize);
  }

  addRemotePlayer(p) {
    if (this.remotePlayers.has(p.id)) return;
    const group = new THREE.Group();
    const color = p.team === 'red' ? 0xff0055 : p.team === 'blue' ? 0x0088ff : p.isAdmin ? 0xffdd00 : 0xff00ea;
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 1.5, 0.6),
      new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35 })
    );
    body.position.y = 0.75;
    body.userData = { playerId: p.id, headshot: false };

    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.55, 0.55),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: color, emissiveIntensity: 0.5 })
    );
    head.position.y = 1.8;
    head.userData = { playerId: p.id, headshot: true };

    group.add(body, head);
    group.position.set(p.x, p.y, p.z);
    group.visible = !p.invisible;
    this.scene.add(group);
    this.remotePlayers.set(p.id, { group, data: p });
  }

  updateRemotePlayer(d) {
    const rp = this.remotePlayers.get(d.id);
    if (!rp) return;
    rp.group.position.set(d.x, d.y, d.z);
    rp.group.rotation.y = d.yaw;
    rp.group.scale.y = d.isSliding ? 0.65 : 1;
  }

  removeRemotePlayer(id) {
    const rp = this.remotePlayers.get(id);
    if (rp) {
      this.scene.remove(rp.group);
      this.remotePlayers.delete(id);
    }
  }

  spawnTracer(start, end, color = 0x00f3ff) {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(start.x, start.y, start.z),
      new THREE.Vector3(end.x, end.y, end.z)
    ]);
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);
    this.tracers.push({ line, life: 0.08 });
  }

  spawnParticles(pos, color = 0x00f3ff, count = 10) {
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.16, 0.16),
        new THREE.MeshBasicMaterial({ color })
      );
      m.position.set(pos.x, pos.y, pos.z);
      this.scene.add(m);
      this.particles.push({
        mesh: m,
        vel: new THREE.Vector3((Math.random() - 0.5) * 9, Math.random() * 8, (Math.random() - 0.5) * 9),
        life: 0.45 + Math.random() * 0.25
      });
    }
  }

  shoot() {
    const wep = this.weapons[this.currentWeaponId];
    if (!wep || this.reloading) return;
    const now = performance.now();
    if (now - this.lastShot < wep.fireRate) return;
    if (!this.infiniteAmmo && wep.type !== 'melee' && this.ammo <= 0) {
      this.sound.playEmpty();
      this.reload();
      return;
    }

    this.lastShot = now;
    if (!this.infiniteAmmo && wep.type !== 'melee') this.ammo--;
    this.cb.onHudUpdate(wep.name, this.infiniteAmmo ? '∞' : this.ammo, wep.magSize);

    this.sound.playShot(wep.id, 0, 0);
    this.shake = Math.min(0.08, wep.recoil * 1.4);
    this.recoilOffset = 0.09;
    this.pitch += wep.recoil * (this.isAds ? 0.5 : 1);

    const origin = new THREE.Vector3();
    this.camera.getWorldPosition(origin);

    const raycaster = new THREE.Raycaster();
    const targets = [];
    this.remotePlayers.forEach(rp => {
      if (rp.group.visible) targets.push(...rp.group.children);
    });

    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const end = origin.clone().addScaledVector(dir, wep.range);

    let hitPlayerId = null, isHeadshot = false;
    const spread = this.isAds ? wep.adsSpread : wep.spread;

    for (let i = 0; i < (wep.pellets || 1); i++) {
      const sDir = dir.clone();
      sDir.x += (Math.random() - 0.5) * spread;
      sDir.y += (Math.random() - 0.5) * spread;
      sDir.z += (Math.random() - 0.5) * spread;
      sDir.normalize();

      raycaster.set(origin, sDir);
      const hits = raycaster.intersectObjects(targets, false);
      if (hits.length > 0 && hits[0].distance <= wep.range) {
        hitPlayerId = hits[0].object.userData.playerId;
        isHeadshot = !!hits[0].object.userData.headshot;
        this.spawnParticles(hits[0].point, isHeadshot ? 0xffdd00 : 0xff0055, 8);
        this.spawnTracer(origin.clone().addScaledVector(sDir, 0.5), hits[0].point, wep.color);
      } else {
        this.spawnTracer(origin.clone().addScaledVector(sDir, 0.5), origin.clone().addScaledVector(sDir, Math.min(wep.range, 60)), wep.color);
      }
    }

    this.cb.onShoot({ weapon: wep.id, origin, end, hitPlayerId, isHeadshot });
  }

  reload() {
    const wep = this.weapons[this.currentWeaponId];
    if (!wep || this.reloading || wep.type === 'melee' || this.ammo === wep.magSize) return;
    this.reloading = true;
    this.sound.playReload();
    setTimeout(() => {
      this.ammo = wep.magSize;
      this.reloading = false;
      this.cb.onHudUpdate(wep.name, this.ammo, wep.magSize);
    }, wep.reloadTime || 1200);
  }

  bindEvents() {
    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.composer.setSize(window.innerWidth, window.innerHeight);
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.locked || !this.active) return;
      const mult = this.isAds ? 0.55 : 1;
      this.yaw -= e.movementX * 0.002 * this.sens * mult;
      this.pitch -= e.movementY * 0.002 * this.sens * mult;
      this.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, this.pitch));
    });

    document.addEventListener('mousedown', (e) => {
      if (!this.active) return;
      if (!this.locked) { this.canvas.requestPointerLock(); return; }
      if (e.button === 0) { this.mouseDown = true; this.shoot(); }
      if (e.button === 2) this.isAds = true;
    });

    document.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
      if (e.button === 2) this.isAds = false;
    });
    document.addEventListener('contextmenu', (e) => e.preventDefault());

    document.addEventListener('keydown', (e) => {
      this.keys[e.code] = true;
      if (!this.locked) return;
      if (e.code === 'KeyR') this.reload();
      if (e.code === 'KeyE') this.isAds = true;
      const wepKeys = ['ar', 'sniper', 'shotgun', 'smg', 'pistol', 'katana', 'burst', 'lmg'];
      if (e.code.startsWith('Digit')) {
        const idx = parseInt(e.code.replace('Digit', ''), 10) - 1;
        if (wepKeys[idx]) this.setWeapon(wepKeys[idx]);
      }
    });

    document.addEventListener('keyup', (e) => {
      this.keys[e.code] = false;
      if (e.code === 'KeyE') this.isAds = false;
    });
  }

  updatePhysics(dt) {
    if (!this.active) return;
    if (this.mouseDown && this.weapons[this.currentWeaponId]?.type === 'auto') this.shoot();

    this.isSliding = !!(this.keys['ShiftLeft'] || this.keys['KeyC']);
    const speed = this.isSliding ? this.physics.slideSpeed : this.physics.moveSpeed;

    const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const move = new THREE.Vector3();

    if (this.keys['KeyW']) move.add(fwd);
    if (this.keys['KeyS']) move.sub(fwd);
    if (this.keys['KeyD']) move.add(right);
    if (this.keys['KeyA']) move.sub(right);
    if (move.lengthSq() > 0) move.normalize();

    this.pos.addScaledVector(move, speed * dt);

    if (this.flyMode) {
      if (this.keys['Space']) this.pos.y += speed * dt;
      if (this.keys['ControlLeft']) this.pos.y -= speed * dt;
      this.vel.y = 0;
    } else {
      if (this.keys['Space'] && this.onGround) {
        this.vel.y = this.physics.jumpForce;
        this.onGround = false;
      }
      this.vel.y -= this.physics.gravity * dt;
      this.pos.y += this.vel.y * dt;
      if (this.pos.y <= 1.7) {
        this.pos.y = 1.7;
        this.vel.y = 0;
        this.onGround = true;
      }
    }

    // Giới hạn trong arena
    this.pos.x = Math.max(-38, Math.min(38, this.pos.x));
    this.pos.z = Math.max(-38, Math.min(38, this.pos.z));

    // Step audio & bobbing
    if (move.lengthSq() > 0 && (this.onGround || this.flyMode)) {
      this.stepTimer -= dt;
      if (this.stepTimer <= 0) {
        this.sound.playStep(this.isSliding);
        this.stepTimer = this.isSliding ? 0.16 : 0.34;
      }
    }

    // Camera transform + Slide tilt + Screen shake
    const camHeight = this.isSliding ? -0.55 : 0;
    const targetFov = this.isAds ? (this.weapons[this.currentWeaponId]?.adsFov || 52) : this.baseFov;
    this.camera.fov += (targetFov - this.camera.fov) * 0.2;
    this.camera.updateProjectionMatrix();

    this.camera.position.set(this.pos.x, this.pos.y + camHeight, this.pos.z);
    const euler = new THREE.Euler(
      this.pitch + (Math.random() - 0.5) * this.shake,
      this.yaw + (Math.random() - 0.5) * this.shake,
      (this.keys['KeyA'] ? 0.03 : this.keys['KeyD'] ? -0.03 : 0),
      'YXZ'
    );
    this.camera.quaternion.setFromEuler(euler);
    this.shake *= 0.8;

    // Weapon bob & recoil
    this.recoilOffset *= 0.78;
    const bob = move.lengthSq() > 0 ? Math.sin(performance.now() * 0.012) * 0.018 : 0;
    this.weaponGroup.position.set(this.isAds ? 0 : 0.32, -0.28 + bob, -0.55 + this.recoilOffset);

    this.cb.onMove({ x: this.pos.x, y: this.pos.y - 1.7, z: this.pos.z, yaw: this.yaw, pitch: this.pitch, weapon: this.currentWeaponId, isSliding: this.isSliding });
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.updatePhysics(dt);

    // Tracers & Particles
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i];
      t.life -= dt;
      t.line.material.opacity = Math.max(0, t.life / 0.08);
      if (t.life <= 0) { this.scene.remove(t.line); this.tracers.splice(i, 1); }
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      p.vel.y -= 18 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      if (p.life <= 0) { this.scene.remove(p.mesh); this.particles.splice(i, 1); }
    }

    this.composer.render();
  }
}