export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.volume = 0.6;
  }

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  setVolume(v) {
    this.volume = v;
  }

  playShot(weaponId, distance = 0, pan = 0) {
    if (!this.ctx || this.volume <= 0) return;
    const now = this.ctx.currentTime;
    const atten = Math.max(0.05, 1 - distance / 90) * this.volume;

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    panner.connect(this.ctx.destination);

    if (weaponId === 'katana') {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(600, now);
      osc.frequency.exponentialRampToValueAtTime(120, now + 0.14);
      gain.gain.setValueAtTime(0.3 * atten, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      osc.connect(gain); gain.connect(panner);
      osc.start(now); osc.stop(now + 0.15);
      return;
    }

    // White noise burst
    const duration = weaponId === 'sniper' ? 0.35 : weaponId === 'shotgun' ? 0.25 : 0.1;
    const bufSize = this.ctx.sampleRate * duration;
    const buffer = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(weaponId === 'sniper' ? 900 : weaponId === 'shotgun' ? 1400 : 2800, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime((weaponId === 'sniper' ? 0.7 : 0.38) * atten, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    noise.connect(filter); filter.connect(gain); gain.connect(panner);
    noise.start(now);

    // Punchy low oscillator
    const osc = this.ctx.createOscillator();
    const oGain = this.ctx.createGain();
    osc.type = weaponId === 'sniper' ? 'sawtooth' : 'square';
    osc.frequency.setValueAtTime(weaponId === 'sniper' ? 180 : 150, now);
    osc.frequency.exponentialRampToValueAtTime(35, now + (weaponId === 'sniper' ? 0.25 : 0.08));
    oGain.gain.setValueAtTime(0.28 * atten, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(oGain); oGain.connect(panner);
    osc.start(now); osc.stop(now + 0.25);
  }

  playHitmarker(headshot = false) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(headshot ? 1400 : 950, now);
    osc.frequency.exponentialRampToValueAtTime(headshot ? 1900 : 400, now + 0.07);
    gain.gain.setValueAtTime(0.25 * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(gain); gain.connect(this.ctx.destination);
    osc.start(now); osc.stop(now + 0.08);
  }

  playReload() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.setValueAtTime(520, now + 0.08);
    gain.gain.setValueAtTime(0.2 * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain); gain.connect(this.ctx.destination);
    osc.start(now); osc.stop(now + 0.16);
  }

  playEmpty() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.frequency.setValueAtTime(750, now);
    gain.gain.setValueAtTime(0.12 * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(gain); gain.connect(this.ctx.destination);
    osc.start(now); osc.stop(now + 0.04);
  }

  playStep(sliding = false) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(sliding ? 180 : 95, now);
    osc.frequency.exponentialRampToValueAtTime(40, now + (sliding ? 0.12 : 0.05));
    gain.gain.setValueAtTime(0.06 * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (sliding ? 0.12 : 0.05));
    osc.connect(gain); gain.connect(this.ctx.destination);
    osc.start(now); osc.stop(now + 0.12);
  }
}