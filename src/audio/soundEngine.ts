import { formatAnnouncementForSpeech } from '../sim/paFormat.ts';
import type { TrackPose, TrainState } from '../sim/types.ts';

interface AudioManifestEntry {
  role: string;
  url: string;
  title: string;
  source?: string;
}

interface DecodedRealTrack {
  role: string;
  title: string;
  buffer: AudioBuffer;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private reverbSendGain: GainNode | null = null;
  private reverbWetGain: GainNode | null = null;

  // Procedural R160/R142 4-Layer AC Propulsion (IGBT-VVVF Inverter, Helical Gearbox, Sub-Bass, Cab HVAC)
  private inverterOsc1: OscillatorNode | null = null;
  private inverterOsc2: OscillatorNode | null = null;
  private inverterOsc3: OscillatorNode | null = null;
  private inverterFilter: BiquadFilterNode | null = null;
  private inverterGain: GainNode | null = null;
  private gearboxOsc: OscillatorNode | null = null;
  private gearboxFilter: BiquadFilterNode | null = null;
  private gearboxGain: GainNode | null = null;
  private hvacGain: GainNode | null = null;

  // Tunnel, Track, Steel-Wheel Rolling & Viaduct Steel Noise
  private rumbleGain: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private wheelMidFilter: BiquadFilterNode | null = null;
  private wheelHighFilter: BiquadFilterNode | null = null;
  private steelRollGain: GainNode | null = null;
  private railNoiseBuf: AudioBuffer | null = null;
  private viaductGain: GainNode | null = null;
  private viaductFilter: BiquadFilterNode | null = null;

  // Stick-Slip Multi-Band Curve Flange Squeal & Low-speed Brake Squeal
  private flangeOsc: OscillatorNode | null = null;
  private flangeBand1: BiquadFilterNode | null = null;
  private flangeBand2: BiquadFilterNode | null = null;
  private flangeBand3: BiquadFilterNode | null = null;
  private flangeGain: GainNode | null = null;
  private brakeSquealOsc: OscillatorNode | null = null;
  private brakeSquealGain: GainNode | null = null;

  // Dual-tone NYC Subway Horn
  private hornOsc1: OscillatorNode | null = null;
  private hornOsc2: OscillatorNode | null = null;
  private hornGain: GainNode | null = null;

  // Passing AI Train Doppler Whoosh
  private aiWhooshGain: GainNode | null = null;
  private aiWhooshFilter: BiquadFilterNode | null = null;

  // Hybrid Real Audio Stems
  private realTracks = new Map<string, DecodedRealTrack>();
  private realTitles: string[] = [];
  private realLoadingStarted = false;
  private ambienceSrc: AudioBufferSourceNode | null = null;
  private ambienceGain: GainNode | null = null;
  private ambienceFilter: BiquadFilterNode | null = null;
  private railRollSrc: AudioBufferSourceNode | null = null;
  private railRollGain: GainNode | null = null;
  private railClackSrc: AudioBufferSourceNode | null = null;
  private railClackGain: GainNode | null = null;
  private clackSampleIndex = 0;

  private muted = false;
  private volume = 0.7;
  private initialized = false;
  private clackDistAccum = 0;
  private lastDeadmanBeep = 0;
  private lastNotch = -2;
  private preferredVoice: SpeechSynthesisVoice | null = null;
  private voiceHooked = false;

  private pickPreferredVoice(): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    if (!this.voiceHooked && typeof window.speechSynthesis.addEventListener === 'function') {
      this.voiceHooked = true;
      window.speechSynthesis.addEventListener('voiceschanged', () => {
        this.preferredVoice = null;
      });
    }
    if (this.preferredVoice) return this.preferredVoice;
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;
    const usVoices = voices.filter((v) => /en[-_]us/i.test(v.lang));
    const pool = usVoices.length > 0 ? usVoices : voices.filter((v) => /^en/i.test(v.lang));
    this.preferredVoice =
      pool.find((v) => /google us english|samantha|aria|jenny|natural|ava|allison/i.test(v.name)) ??
      pool[0] ??
      null;
    return this.preferredVoice;
  }
  private lastDoorState: TrainState['doorState'] = 'CLOSED';
  private lastCompressorAt = 0;
  private lastAiPassTriggeredAt = -10;
  private prevAiDistM = 999;

  unlock(): void {
    if (this.initialized) {
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -10;
      compressor.knee.value = 12;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.16;
      compressor.connect(ctx.destination);

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : this.volume * 0.6;
      master.connect(compressor);
      this.masterGain = master;

      // Dynamic subterranean concrete + tile convolution reverb
      const revSend = ctx.createGain();
      revSend.gain.value = 0.5;
      const convolver = ctx.createConvolver();
      convolver.buffer = this.buildTunnelImpulse(ctx, 1.55);
      const revWet = ctx.createGain();
      revWet.gain.value = 0.25;
      revSend.connect(convolver);
      convolver.connect(revWet);
      revWet.connect(master);
      this.reverbSendGain = revSend;
      this.reverbWetGain = revWet;

      // 1a. Multi-stage IGBT-VVVF AC Traction Inverter (warm stepped sine/triangle through resonant bandpass)
      const invGain = ctx.createGain();
      invGain.gain.value = 0;
      const invFilter = ctx.createBiquadFilter();
      invFilter.type = 'bandpass';
      invFilter.frequency.value = 340;
      invFilter.Q.value = 3.5;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.value = 215;
      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 322;
      const osc3 = ctx.createOscillator();
      osc3.type = 'sine';
      osc3.frequency.value = 108;

      const osc2Gain = ctx.createGain();
      osc2Gain.gain.value = 0.36;
      const osc3Gain = ctx.createGain();
      osc3Gain.gain.value = 0.52;
      osc1.connect(invFilter);
      osc2.connect(osc2Gain);
      osc2Gain.connect(invFilter);
      osc3.connect(osc3Gain);
      osc3Gain.connect(invFilter);

      invFilter.connect(invGain);
      invGain.connect(master);
      invGain.connect(revSend);
      osc1.start();
      osc2.start();
      osc3.start();
      this.inverterOsc1 = osc1;
      this.inverterOsc2 = osc2;
      this.inverterOsc3 = osc3;
      this.inverterFilter = invFilter;
      this.inverterGain = invGain;

      // Shared 2.5s white noise buffer for tunnel rumble, gearbox growl, viaduct resonance, flange squeal & AI whoosh
      const noiseLen = Math.floor(ctx.sampleRate * 2.5);
      const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const nData = noiseBuf.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        nData[i] = Math.random() * 2 - 1;
      }

      // 1b. Continuous Helical Traction Gearbox & Motor Growl (low-noise tonal mesh, zero white-noise static)
      const gOsc = ctx.createOscillator();
      gOsc.type = 'triangle';
      gOsc.frequency.value = 95;
      const gNoise = ctx.createBufferSource();
      gNoise.buffer = noiseBuf;
      gNoise.loop = true;
      const gNoiseGain = ctx.createGain();
      gNoiseGain.gain.value = 0.025;
      const gFilter = ctx.createBiquadFilter();
      gFilter.type = 'bandpass';
      gFilter.frequency.value = 210;
      gFilter.Q.value = 2.6;
      const gGain = ctx.createGain();
      gGain.gain.value = 0;
      gOsc.connect(gFilter);
      gNoise.connect(gNoiseGain);
      gNoiseGain.connect(gFilter);
      gFilter.connect(gGain);
      gGain.connect(master);
      gGain.connect(revSend);
      gOsc.start();
      gNoise.start();
      this.gearboxOsc = gOsc;
      this.gearboxFilter = gFilter;
      this.gearboxGain = gGain;

      // 1c. Faint Cab HVAC / Static Auxiliary Converter Hum
      const hvacGain = ctx.createGain();
      hvacGain.gain.value = 0.005;
      const hv1 = ctx.createOscillator();
      hv1.type = 'sine';
      hv1.frequency.value = 60;
      const hv2 = ctx.createOscillator();
      hv2.type = 'sine';
      hv2.frequency.value = 120;
      const hv2Gain = ctx.createGain();
      hv2Gain.gain.value = 0.35;
      hv1.connect(hvacGain);
      hv2.connect(hv2Gain);
      hv2Gain.connect(hvacGain);
      hvacGain.connect(master);
      hv1.start();
      hv2.start();
      this.hvacGain = hvacGain;

      // 2. Heavy Sub-Bass Tunnel & Trackbed Bogie Rumble (strictly sub-95Hz deep rumble, no mid/high static)
      this.railNoiseBuf = noiseBuf;
      const rumbleSrc = ctx.createBufferSource();
      rumbleSrc.buffer = noiseBuf;
      rumbleSrc.loop = true;
      const rFilter = ctx.createBiquadFilter();
      rFilter.type = 'lowpass';
      rFilter.frequency.value = 72;
      rFilter.Q.value = 1.65;
      const rGain = ctx.createGain();
      rGain.gain.value = 0;
      rumbleSrc.connect(rFilter);
      rFilter.connect(rGain);
      rGain.connect(master);
      rGain.connect(revSend);
      rumbleSrc.start();
      this.rumbleFilter = rFilter;
      this.rumbleGain = rGain;

      // 2a. Continuous Steel-Wheel-on-Steel-Rail Rolling Resonance (warm low-mid iron resonance, zero high static)
      const wSrc = ctx.createBufferSource();
      wSrc.buffer = noiseBuf;
      wSrc.loop = true;
      const wMid = ctx.createBiquadFilter();
      wMid.type = 'bandpass';
      wMid.frequency.value = 210;
      wMid.Q.value = 2.4;
      const wMidMix = ctx.createGain();
      wMidMix.gain.value = 0.55;
      const wHigh = ctx.createBiquadFilter();
      wHigh.type = 'bandpass';
      wHigh.frequency.value = 460;
      wHigh.Q.value = 2.8;
      const wHighMix = ctx.createGain();
      wHighMix.gain.value = 0.14;
      const wGain = ctx.createGain();
      wGain.gain.value = 0;
      wSrc.connect(wMid);
      wMid.connect(wMidMix);
      wMidMix.connect(wGain);
      wSrc.connect(wHigh);
      wHigh.connect(wHighMix);
      wHighMix.connect(wGain);
      wGain.connect(master);
      wGain.connect(revSend);
      wSrc.start();
      this.wheelMidFilter = wMid;
      this.wheelHighFilter = wHigh;
      this.steelRollGain = wGain;

      // 2b. Bridge / Elevated Steel Viaduct Girder Resonance
      const viaSrc = ctx.createBufferSource();
      viaSrc.buffer = noiseBuf;
      viaSrc.loop = true;
      const vFilter = ctx.createBiquadFilter();
      vFilter.type = 'bandpass';
      vFilter.frequency.value = 86;
      vFilter.Q.value = 2.6;
      const vGain = ctx.createGain();
      vGain.gain.value = 0;
      viaSrc.connect(vFilter);
      vFilter.connect(vGain);
      vGain.connect(master);
      viaSrc.start();
      this.viaductFilter = vFilter;
      this.viaductGain = vGain;

      // 2c. Passing AI Train Doppler Whoosh
      const aiSrc = ctx.createBufferSource();
      aiSrc.buffer = noiseBuf;
      aiSrc.loop = true;
      const aiFilter = ctx.createBiquadFilter();
      aiFilter.type = 'bandpass';
      aiFilter.frequency.value = 420;
      aiFilter.Q.value = 1.4;
      const aiGain = ctx.createGain();
      aiGain.gain.value = 0;
      aiSrc.connect(aiFilter);
      aiFilter.connect(aiGain);
      aiGain.connect(master);
      aiGain.connect(revSend);
      aiSrc.start();
      this.aiWhooshFilter = aiFilter;
      this.aiWhooshGain = aiGain;

      // 3. Stick-Slip Multi-Band Resonant Steel Curve Flange Squeal & Low-speed Brake Squeal
      const fExciterNoise = ctx.createBufferSource();
      fExciterNoise.buffer = noiseBuf;
      fExciterNoise.loop = true;
      const fOsc = ctx.createOscillator();
      fOsc.type = 'sawtooth';
      fOsc.frequency.value = 545;
      const fOscMix = ctx.createGain();
      fOscMix.gain.value = 0.28;

      const makeBand = (freq: number, q: number) => {
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = freq;
        bp.Q.value = q;
        return bp;
      };
      const fb1 = makeBand(2180, 18);
      const fb2 = makeBand(3420, 22);
      const fb3 = makeBand(4750, 26);

      const shaperCurve = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = (i / 128) - 1;
        shaperCurve[i] = Math.tanh(x * 2.2);
      }
      const fShaper = ctx.createWaveShaper();
      fShaper.curve = shaperCurve;
      const fGain = ctx.createGain();
      fGain.gain.value = 0;

      fOsc.connect(fOscMix);
      for (const band of [fb1, fb2, fb3]) {
        fExciterNoise.connect(band);
        fOscMix.connect(band);
        band.connect(fShaper);
      }
      fShaper.connect(fGain);
      fGain.connect(master);
      fGain.connect(revSend);
      fExciterNoise.start();
      fOsc.start();
      this.flangeOsc = fOsc;
      this.flangeBand1 = fb1;
      this.flangeBand2 = fb2;
      this.flangeBand3 = fb3;
      this.flangeGain = fGain;

      const bOsc = ctx.createOscillator();
      bOsc.type = 'triangle';
      bOsc.frequency.value = 2120;
      const bGain = ctx.createGain();
      bGain.gain.value = 0;
      bOsc.connect(bGain);
      bGain.connect(master);
      bGain.connect(revSend);
      bOsc.start();
      this.brakeSquealOsc = bOsc;
      this.brakeSquealGain = bGain;

      // 4. Dual-Tone NYC Subway Horn (370 Hz + 466 Hz)
      const hGain = ctx.createGain();
      hGain.gain.value = 0;
      const h1 = ctx.createOscillator();
      h1.type = 'sawtooth';
      h1.frequency.value = 370;
      const h2 = ctx.createOscillator();
      h2.type = 'sawtooth';
      h2.frequency.value = 466;
      const hFilter = ctx.createBiquadFilter();
      hFilter.type = 'lowpass';
      hFilter.frequency.value = 1550;
      h1.connect(hFilter);
      h2.connect(hFilter);
      hFilter.connect(hGain);
      hGain.connect(master);
      hGain.connect(revSend);
      h1.start();
      h2.start();
      this.hornOsc1 = h1;
      this.hornOsc2 = h2;
      this.hornGain = hGain;

      this.initialized = true;
      void this.loadRealTracks();
    } catch {
      // Ignore if Web Audio blocked in restricted environment
    }
  }

  private buildTunnelImpulse(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    const earlyMs = [18, 37, 64, 98];

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / ctx.sampleRate;
        const decay = Math.exp(-t * 3.1);
        const raw = (Math.random() * 2 - 1) * decay;
        lp = lp * 0.72 + raw * 0.28;
        data[i] = lp;
      }
      for (let e = 0; e < earlyMs.length; e++) {
        const idx = Math.floor(((earlyMs[e]! + ch * 6) / 1000) * ctx.sampleRate);
        if (idx < length) {
          data[idx] += 0.45 / (e + 1);
        }
      }
    }
    return impulse;
  }

  private async loadRealTracks(): Promise<void> {
    if (this.realLoadingStarted || !this.ctx || typeof fetch === 'undefined') return;
    this.realLoadingStarted = true;
    try {
      const res = await fetch('/audio/manifest.json');
      if (!res.ok) return;
      const manifest = (await res.json()) as { tracks?: AudioManifestEntry[] };
      const entries = Array.isArray(manifest?.tracks) ? manifest.tracks : [];
      for (const entry of entries) {
        try {
          const audioRes = await fetch(entry.url);
          if (!audioRes.ok || !this.ctx) continue;
          const ab = await audioRes.arrayBuffer();
          const buffer = await this.ctx.decodeAudioData(ab);
          this.realTracks.set(entry.role, { role: entry.role, title: entry.title, buffer });
          if (!this.realTitles.includes(entry.title)) {
            this.realTitles.push(entry.title);
          }
          if (entry.role === 'ambience') this.startAmbienceLoop(buffer);
          if (entry.role === 'railRoll') this.startRailRollLoop(buffer);
          if (entry.role === 'railClack') this.startRailClackLoop(buffer);
        } catch {
          // Skip undecodable stem cleanly and continue hybrid synthesis
        }
      }
    } catch {
      // Manifest unavailable — procedural synthesis remains active
    }
  }

  private startAmbienceLoop(buffer: AudioBuffer): void {
    if (!this.ctx || !this.masterGain || this.ambienceSrc) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1800;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.08;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start();
    this.ambienceSrc = src;
    this.ambienceFilter = filter;
    this.ambienceGain = gain;
  }

  private startRailRollLoop(buffer: AudioBuffer): void {
    if (!this.ctx || !this.masterGain || this.railRollSrc) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    // Low-pass at 380 Hz so the real subway ride stem adds warm underbody rail resonance without high static
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 380;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    if (this.reverbSendGain) gain.connect(this.reverbSendGain);
    src.start();
    this.railRollSrc = src;
    this.railRollGain = gain;
  }

  private startRailClackLoop(buffer: AudioBuffer): void {
    if (!this.ctx || !this.masterGain || this.railClackSrc) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    // Boost the punchy 80-750 Hz steel wheel-on-rail joint "ka-chunk" frequencies from the real wagon recording
    const lowShelf = this.ctx.createBiquadFilter();
    lowShelf.type = 'lowshelf';
    lowShelf.frequency.value = 165;
    lowShelf.gain.value = 5.5;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2200;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    src.connect(lowShelf);
    lowShelf.connect(lp);
    lp.connect(gain);
    gain.connect(this.masterGain);
    if (this.reverbSendGain) gain.connect(this.reverbSendGain);
    src.start();
    this.railClackSrc = src;
    this.railClackGain = gain;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      const target = muted ? 0 : this.volume * 0.6;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.05);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setVolume(vol01: number): void {
    this.volume = Math.max(0, Math.min(1, vol01));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume * 0.6, this.ctx.currentTime, 0.04);
    }
  }

  getVolume(): number {
    return this.volume;
  }

  getAudioStatus(): { realTracksLoaded: number; titles: string[] } {
    return {
      realTracksLoaded: this.realTracks.size,
      titles: [...this.realTitles],
    };
  }

  update(
    train: TrainState,
    pose: TrackPose,
    dt: number,
    elapsedSec: number,
    nearestAiDistM = 999,
    nearestAiSpeedMps = 0,
    nearStation = false
  ): void {
    if (!this.ctx || !this.initialized) return;
    const now = this.ctx.currentTime;
    const speed = train.speedMps;
    const speedNorm = Math.min(1, speed / 22);

    // 0. Dynamic tunnel reverb modulation (rich echo in tubes/tunnels, dry on elevated/bridge)
    if (this.reverbWetGain) {
      const wet = 0.05 + (1 - pose.portalExposure) * 0.34;
      this.reverbWetGain.gain.setTargetAtTime(wet, now, 0.12);
    }

    // 1. 4-Layer R160/R142 AC Propulsion (Stepped IGBT-VVVF Inverter + Helical Gearbox + Sub-Bass + Cab HVAC)
    const isTraction = train.notch > 0 && train.doorState === 'CLOSED' && !train.tripped;
    const isDynamicBrake = train.notch < 0 && speed > 1.8 && !train.tripped;
    const notchFrac = isTraction ? train.notch / 4 : Math.abs(train.notch) / 4;
    if (
      this.inverterOsc1 &&
      this.inverterOsc2 &&
      this.inverterOsc3 &&
      this.inverterFilter &&
      this.inverterGain
    ) {
      if (isTraction || isDynamicBrake) {
        let baseFreq = 215 + speed * 26;
        if (speed >= 3 && speed < 7.5) baseFreq = 295 + (speed - 3) * 41;
        else if (speed >= 7.5 && speed < 12.5) baseFreq = 480 + (speed - 7.5) * 56;
        else if (speed >= 12.5) baseFreq = 760 + (speed - 12.5) * 42;
        const clampedFreq = Math.min(1080, Math.max(195, baseFreq));

        this.inverterOsc1.frequency.setTargetAtTime(clampedFreq, now, 0.04);
        this.inverterOsc2.frequency.setTargetAtTime(clampedFreq * 1.5, now, 0.04);
        this.inverterOsc3.frequency.setTargetAtTime(clampedFreq * 0.5, now, 0.04);
        this.inverterFilter.frequency.setTargetAtTime(clampedFreq * 1.15, now, 0.05);

        const amp = (isTraction ? 0.025 : 0.019) * Math.min(1, notchFrac);
        this.inverterGain.gain.setTargetAtTime(amp, now, 0.05);
      } else {
        this.inverterGain.gain.setTargetAtTime(0, now, 0.07);
      }
    }

    if (this.gearboxOsc && this.gearboxFilter && this.gearboxGain) {
      this.gearboxOsc.frequency.setTargetAtTime(78 + speed * 17, now, 0.05);
      this.gearboxFilter.frequency.setTargetAtTime(Math.min(540, 155 + speed * 19), now, 0.05);
      const gearAmp =
        isTraction || isDynamicBrake
          ? 0.02 * Math.min(1, notchFrac)
          : speed > 1.2
            ? 0.008 * speedNorm
            : 0;
      this.gearboxGain.gain.setTargetAtTime(gearAmp, now, 0.07);
    }

    if (this.hvacGain) {
      this.hvacGain.gain.setTargetAtTime(train.doorState === 'CLOSED' ? 0.005 : 0.003, now, 0.25);
    }

    // 2. Heavy Sub-Bass Tunnel Rumble, Low-Mid Steel-Wheel Rolling & Elevated Viaduct Resonance
    const hasRealRoll = this.realTracks.has('railRoll');
    if (this.rumbleGain && this.rumbleFilter) {
      const tunnelBoost = 1.0 + (1 - pose.portalExposure) * 0.25;
      const baseRumble = hasRealRoll ? 0.22 : 0.3;
      this.rumbleGain.gain.setTargetAtTime(speedNorm * baseRumble * tunnelBoost, now, 0.08);
      const centerHz = Math.min(92, 52 + speed * 1.8 + (1 - pose.portalExposure) * 10);
      this.rumbleFilter.frequency.setTargetAtTime(centerHz, now, 0.08);
    }

    if (this.steelRollGain && this.wheelMidFilter && this.wheelHighFilter) {
      const steelAmp =
        speed > 0.5
          ? Math.pow(speedNorm, 0.85) * (0.045 + (1 - pose.portalExposure) * 0.035)
          : 0;
      this.steelRollGain.gain.setTargetAtTime(steelAmp, now, 0.07);
      this.wheelMidFilter.frequency.setTargetAtTime(Math.min(390, 175 + speed * 9.5), now, 0.06);
      this.wheelHighFilter.frequency.setTargetAtTime(Math.min(780, 390 + speed * 17), now, 0.06);
    }

    const isSteelStructure =
      pose.structure === 'bridge_manhattan' ||
      pose.structure === 'bridge_approach' ||
      pose.structure === 'elevated';
    if (this.viaductGain && this.viaductFilter) {
      const girderAmp = isSteelStructure ? speedNorm * 0.22 : 0;
      this.viaductGain.gain.setTargetAtTime(girderAmp, now, 0.1);
      this.viaductFilter.frequency.setTargetAtTime(68 + speed * 3.6, now, 0.08);
    }

    // 2b. Hybrid Real Audio Stems (Station Ambience + Low-Filtered Underbody Rail Thunder)
    if (this.ambienceGain && this.ambienceFilter) {
      const doorsOpen = train.doorState !== 'CLOSED';
      const targetGain = doorsOpen ? 0.32 : nearStation ? 0.12 : 0.025;
      const targetCutoff = doorsOpen ? 7200 : nearStation ? 1500 : 520;
      this.ambienceGain.gain.setTargetAtTime(targetGain, now, 0.18);
      this.ambienceFilter.frequency.setTargetAtTime(targetCutoff, now, 0.18);
    }

    if (this.railRollSrc && this.railRollGain) {
      const activeRoll = speed > 0.5 ? Math.min(1, speed / 18) * 0.24 : 0;
      this.railRollGain.gain.setTargetAtTime(activeRoll, now, 0.08);
      this.railRollSrc.playbackRate.setTargetAtTime(0.75 + (speed / 24) * 0.5, now, 0.1);
    }

    if (this.railClackSrc && this.railClackGain) {
      // Real recorded train wheel-on-rail joint knocking ("Стук колёс поезда.ogg") scaled in tempo and level with train speed
      const activeClack =
        speed > 0.55
          ? Math.min(1, 0.25 + (speed / 16) * 0.75) * (0.58 + (1 - pose.portalExposure) * 0.16)
          : 0;
      this.railClackGain.gain.setTargetAtTime(activeClack, now, 0.06);
      this.railClackSrc.playbackRate.setTargetAtTime(
        Math.min(1.55, Math.max(0.58, 0.62 + (speed / 18) * 0.78)),
        now,
        0.08
      );
    }

    // 3. Prominent Rhythmic 4-Axle Subway Bogie Rail-Joint "KA-CHUNK ... KA-CHUNK" every 10.2m (~33ft rail panel)
    if (speed > 0.55) {
      this.clackDistAccum += speed * dt;
      if (this.clackDistAccum >= 10.2) {
        this.clackDistAccum -= 10.2;
        this.playRailClack(Math.min(1, 0.38 + (speed / 16) * 0.62), isSteelStructure, speed);
      }
    }

    // 4. Multi-Band Stick-Slip Curve Flange Squeal & Low-Speed Cast-Iron Brake Squeal
    if (this.flangeGain && this.flangeBand1 && this.flangeBand2 && this.flangeBand3 && this.flangeOsc) {
      const curveFactor = Math.max(0, Math.min(1, (pose.curvature - 0.0018) * 155));
      const speedFactor = speed > 2.5 ? Math.min(1, (speed - 2.5) / 6.0) : 0;
      const stickSlip = 0.62 + 0.38 * Math.sin(elapsedSec * 19.3) * Math.sin(elapsedSec * 7.1);
      const curveMod = 1 + Math.sin(elapsedSec * 5.7) * 0.045;
      this.flangeBand1.frequency.setTargetAtTime(2180 * curveMod, now, 0.04);
      this.flangeBand2.frequency.setTargetAtTime(3420 * (2 - curveMod), now, 0.04);
      this.flangeBand3.frequency.setTargetAtTime(4750 * curveMod, now, 0.04);
      this.flangeOsc.frequency.setTargetAtTime(530 + Math.sin(elapsedSec * 11.4) * 38, now, 0.04);
      this.flangeGain.gain.setTargetAtTime(curveFactor * speedFactor * stickSlip * 0.075, now, 0.05);
    }

    if (this.brakeSquealGain && this.brakeSquealOsc) {
      const lowSpeedBrake =
        train.notch < 0 && speed > 0.25 && speed < 5.6
          ? Math.sin(((speed - 0.25) / 5.35) * Math.PI) * (Math.abs(train.notch) / 5)
          : 0;
      this.brakeSquealGain.gain.setTargetAtTime(lowSpeedBrake * 0.024, now, 0.05);
      this.brakeSquealOsc.frequency.setTargetAtTime(2060 + Math.sin(elapsedSec * 11) * 45, now, 0.04);
    }

    // 5. Passing AI Train Doppler + Real Sample Trigger
    if (this.aiWhooshGain && this.aiWhooshFilter) {
      const closingSpeed = speed + nearestAiSpeedMps;
      const prox = nearestAiDistM < 42 ? Math.max(0, 1 - nearestAiDistM / 42) : 0;
      const dopplerPitch = nearestAiDistM < this.prevAiDistM ? 620 : 250;
      this.aiWhooshGain.gain.setTargetAtTime(prox * Math.min(1, closingSpeed / 16) * 0.34, now, 0.06);
      this.aiWhooshFilter.frequency.setTargetAtTime(dopplerPitch, now, 0.09);

      if (
        nearestAiDistM < 26 &&
        closingSpeed > 5 &&
        elapsedSec - this.lastAiPassTriggeredAt > 4.5
      ) {
        this.lastAiPassTriggeredAt = elapsedSec;
        this.triggerRealSample('trainPass', 0.38, 1.0, 2.8);
      }
      this.prevAiDistM = nearestAiDistM;
    }

    // 6. Master Controller Notch Detents & Pneumatic Brake Hiss
    if (train.notch !== this.lastNotch) {
      if (this.lastNotch !== -2) {
        this.playNotchDetent(train.notch);
      }
      if (train.notch < this.lastNotch && train.notch < 0) {
        this.playAirHiss(0.08);
      }
      this.lastNotch = train.notch;
    }

    // 7. Pneumatic Door Slide & Rubber Pocket Thud on Door State Changes
    if (train.doorState !== this.lastDoorState) {
      if (train.doorState === 'OPENING' || train.doorState === 'CLOSING') {
        this.playDoorPneumaticSlide(train.doorState === 'CLOSING');
      } else if (train.doorState === 'CLOSED' && this.lastDoorState === 'CLOSING') {
        this.playDoorThud();
      }
      this.lastDoorState = train.doorState;
    }

    // 8. Periodic Under-car Air Compressor Governor Chug (when stopped in station)
    if (speed < 0.3 && elapsedSec - this.lastCompressorAt > 24) {
      this.lastCompressorAt = elapsedSec;
      this.playCompressorPulse();
    }

    // 9. Horn hold
    if (this.hornGain && this.hornOsc1 && this.hornOsc2) {
      this.hornGain.gain.setTargetAtTime(train.hornActive ? 0.16 : 0, now, 0.03);
    }

    // 10. Deadman Warning Buzzer
    if (train.deadmanWarning && elapsedSec - this.lastDeadmanBeep > 0.45) {
      this.lastDeadmanBeep = elapsedSec;
      this.playTone(880, 0.14, 0.12, 'square');
    }
  }

  private triggerRealSample(role: string, gainLevel: number, rate = 1.0, maxDurationSec = 3.0): boolean {
    const stem = this.realTracks.get(role);
    if (!stem || !this.ctx || !this.masterGain || this.muted) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = stem.buffer;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    const now = this.ctx.currentTime;
    const dur = Math.min(stem.buffer.duration, maxDurationSec);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(gainLevel, now + 0.06);
    g.gain.setValueAtTime(gainLevel, now + Math.max(0.08, dur - 0.15));
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(g);
    g.connect(this.masterGain);
    if (this.reverbSendGain) g.connect(this.reverbSendGain);
    src.start(now, 0, dur);
    return true;
  }

  private playNotchDetent(notch: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(notch === 0 ? 520 : 390, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.022);
    g.gain.setValueAtTime(0.07, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.026);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.03);
  }

  private playDoorPneumaticSlide(closing: boolean): void {
    this.playAirHiss(closing ? 0.28 : 0.22);
    if (this.realTracks.has('brakeAir')) {
      this.triggerRealSample('brakeAir', 0.18, closing ? 1.05 : 1.2, 0.75);
    }
  }

  private playDoorThud(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.09);
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(g);
    g.connect(this.masterGain);
    if (this.reverbSendGain) g.connect(this.reverbSendGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  private playCompressorPulse(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(54, now);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 180;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.04, now + 0.18);
    g.gain.setValueAtTime(0.04, now + 1.4);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.9);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 1.95);
  }

  private playRailClack(intensity: number, metallic: boolean, speedMps = 10): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const effSpeed = Math.max(2.2, speedMps);
    const axleGap = Math.min(0.24, 1.84 / effSpeed);
    const truckGap = Math.min(0.62, 5.1 / effSpeed);

    // 1. Trigger a real recorded wheel-joint impact slice from railClack ("Стук колёс поезда.ogg")
    const clackStem = this.realTracks.get('railClack');
    if (clackStem && clackStem.buffer.duration > 4) {
      this.clackSampleIndex = (this.clackSampleIndex + 1) % 16;
      const offsetSec = 1.5 + ((this.clackSampleIndex * 3.7) % Math.max(2, clackStem.buffer.duration - 3.5));
      const sliceDur = Math.min(1.15, truckGap + axleGap + 0.32);
      const src = this.ctx.createBufferSource();
      src.buffer = clackStem.buffer;
      src.playbackRate.value = Math.min(1.42, Math.max(0.76, 0.82 + (speedMps / 20) * 0.45));

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'lowpass';
      bp.frequency.value = metallic ? 2400 : 1850;

      const g = this.ctx.createGain();
      const peak = (metallic ? 0.52 : 0.48) * intensity;
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(peak, now + 0.018);
      g.gain.setValueAtTime(peak, now + Math.max(0.05, sliceDur - 0.14));
      g.gain.exponentialRampToValueAtTime(0.001, now + sliceDur);

      src.connect(bp);
      bp.connect(g);
      g.connect(this.masterGain);
      if (this.reverbSendGain) g.connect(this.reverbSendGain);
      src.start(now, offsetSec, sliceDur);
    }

    // 2. Reinforce with organic sub-bass bogie mass & short damped wooden/concrete tie thud (no synthetic laser sweeps)
    const strikes: Array<{ delay: number; weight: number; accent: boolean }> = [
      { delay: 0, weight: 0.85, accent: false },
      { delay: axleGap, weight: 1.15, accent: true },
      { delay: truckGap, weight: 0.68, accent: false },
      { delay: truckGap + axleGap, weight: 0.92, accent: true },
    ];

    for (let sIdx = 0; sIdx < strikes.length; sIdx++) {
      const st = strikes[sIdx]!;
      const t = now + st.delay;
      const gainScale = intensity * st.weight * (clackStem ? 0.55 : 1.0);

      // Deep physical sub-bass bogie thump (78Hz -> 42Hz)
      const oscLow = this.ctx.createOscillator();
      const gLow = this.ctx.createGain();
      oscLow.type = 'sine';
      oscLow.frequency.setValueAtTime(st.accent ? 76 : 86, t);
      oscLow.frequency.exponentialRampToValueAtTime(st.accent ? 38 : 44, t + 0.075);
      gLow.gain.setValueAtTime((metallic ? 0.28 : 0.32) * gainScale, t);
      gLow.gain.exponentialRampToValueAtTime(0.001, t + 0.088);
      oscLow.connect(gLow);
      gLow.connect(this.masterGain);
      if (this.reverbSendGain) gLow.connect(this.reverbSendGain);
      oscLow.start(t);
      oscLow.stop(t + 0.095);

      // Short damped percussive rail-joint impact burst
      if (this.railNoiseBuf) {
        const nSrc = this.ctx.createBufferSource();
        nSrc.buffer = this.railNoiseBuf;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = metallic ? 420 : 310;
        bp.Q.value = 1.9;
        const ng = this.ctx.createGain();
        ng.gain.setValueAtTime((metallic ? 0.24 : 0.22) * gainScale, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.036);
        nSrc.connect(bp);
        bp.connect(ng);
        ng.connect(this.masterGain);
        if (this.reverbSendGain) ng.connect(this.reverbSendGain);
        nSrc.start(t, (sIdx * 0.41) % 1.6, 0.042);
      }
    }
  }

  playAirHiss(duration = 0.25): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const len = Math.max(256, Math.floor(this.ctx.sampleRate * duration));
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2300;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.masterGain);
    if (this.reverbSendGain) g.connect(this.reverbSendGain);
    src.start(now);

    if (duration >= 0.2 && this.realTracks.has('brakeAir')) {
      this.triggerRealSample('brakeAir', 0.2, 1.0, Math.min(0.9, duration * 1.4));
    }
  }

  playDoorChime(): void {
    // Authentic MTA R160/R142 studio closing chime (G#5 -> E5) with warm bell harmonic
    this.playTone(830.61, 0.22, 0.14, 'sine', 0, true);
    this.playTone(1661.22, 0.12, 0.03, 'triangle', 0, true);
    this.playTone(659.25, 0.34, 0.15, 'sine', 0.19, true);
    this.playTone(1318.51, 0.16, 0.03, 'triangle', 0.19, true);
  }

  playTripDump(): void {
    this.playAirHiss(0.85);
    this.playTone(440, 0.35, 0.18, 'sawtooth', 0, true);
  }

  playBuzzer(): void {
    this.playTone(320, 0.22, 0.14, 'square', 0, false);
  }

  private playTone(
    freq: number,
    duration: number,
    volume: number,
    type: OscillatorType,
    delaySec = 0,
    sendReverb = false
  ): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const start = this.ctx.currentTime + delaySec;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    g.gain.setValueAtTime(volume, start);
    g.gain.exponentialRampToValueAtTime(0.001, start + duration);
    osc.connect(g);
    g.connect(this.masterGain);
    if (sendReverb && this.reverbSendGain) {
      g.connect(this.reverbSendGain);
    }
    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  announce(text: string): void {
    if (this.muted || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const spoken = formatAnnouncementForSpeech(text);
      const utt = new SpeechSynthesisUtterance(spoken);
      const voice = this.pickPreferredVoice();
      if (voice) utt.voice = voice;
      utt.lang = 'en-US';
      utt.rate = 0.98;
      utt.pitch = 1.0;
      utt.volume = Math.min(1, 0.7 * this.volume * 1.4);
      window.speechSynthesis.speak(utt);
    } catch {
      // Ignore speech errors
    }
  }
}
