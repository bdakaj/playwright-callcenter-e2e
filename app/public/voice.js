"use strict";

/**
 * Simulated voice: the browser side of a call without a carrier.
 *
 * It does what a real softphone does locally (asks for the microphone, sends
 * live audio into the call, mutes by disabling the track) so tests exercise
 * permissions and media. The Twilio mode will swap this for the Voice SDK
 * behind the same methods.
 */
window.SimulatedVoice = class SimulatedVoice {
  constructor({ onLevel }) {
    this.onLevel = onLevel;
    this.stream = null;
    this.ctx = null;
    this.raf = 0;
  }

  /** Resolves if the microphone can be used; rejects if access is blocked. */
  async checkMicrophone() {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.ctx = new AudioContext();
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 512;
    this.ctx.createMediaStreamSource(this.stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
      // Speech rarely peaks above a third of full scale, so scale it for a readable meter.
      this.onLevel(this.isMuted() ? 0 : Math.min(1, peak * 3));
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  setMuted(muted) {
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  }

  isMuted() {
    return !!this.stream && this.stream.getAudioTracks().every((t) => !t.enabled);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.stream = this.ctx = null;
    this.onLevel(0);
  }
};
