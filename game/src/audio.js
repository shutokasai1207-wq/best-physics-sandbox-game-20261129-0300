/* Girder Grove — synthesized sound effects with WebAudio.
 * No audio files: every sound is built from oscillators and noise.
 * All calls are safe before any user gesture (context starts lazily). */
'use strict';

var AudioSys = (function () {
  let ctx = null;
  let master = null;
  let enabled = true;

  function ensure() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.35;
      master.connect(ctx.destination);
    } catch (e) {
      ctx = null;
    }
    return ctx;
  }

  function noiseBuffer(seconds) {
    const c = ensure();
    if (!c) return null;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * seconds), c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  function tone(freq, dur, type, vol, slideTo) {
    const c = ensure();
    if (!c) return;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
    g.gain.setValueAtTime(vol || 0.3, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g); g.connect(master);
    osc.start(t); osc.stop(t + dur + 0.02);
  }

  function noise(dur, vol, filterFreq, type) {
    const c = ensure();
    if (!c) return;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = noiseBuffer(dur + 0.05);
    const filter = c.createBiquadFilter();
    filter.type = type || 'lowpass';
    filter.frequency.value = filterFreq || 800;
    const g = c.createGain();
    g.gain.setValueAtTime(vol || 0.3, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter); filter.connect(g); g.connect(master);
    src.start(t); src.stop(t + dur + 0.02);
  }

  return {
    unlock: function () { ensure(); },
    setEnabled: function (v) { enabled = !!v; },
    isEnabled: function () { return enabled; },

    /* A soft wooden thud when something lands. */
    thud: function (strength) {
      if (!enabled) return;
      const s = Math.min(1, strength || 0.5);
      tone(90 + s * 40, 0.14, 'sine', 0.25 + s * 0.4, 55);
      noise(0.08, 0.12 * s, 500);
    },
    /* A creak when a beam is under high stress. */
    creak: function () {
      if (!enabled) return;
      tone(180 + Math.random() * 120, 0.22, 'sawtooth', 0.06, 120);
    },
    /* A sharp crack when a beam snaps. */
    snap: function () {
      if (!enabled) return;
      noise(0.09, 0.4, 2400, 'highpass');
      tone(320, 0.07, 'square', 0.12, 140);
    },

    /* A bright chime when a goal is reached. */
    chime: function () {
      if (!enabled) return;
      tone(523, 0.5, 'sine', 0.25);
      setTimeout(function () { tone(659, 0.5, 'sine', 0.25); }, 90);
      setTimeout(function () { tone(784, 0.7, 'sine', 0.28); }, 180);
    },
    /* A little fanfare for a stage clear. */
    fanfare: function () {
      if (!enabled) return;
      const notes = [523, 659, 784, 1047];
      for (let i = 0; i < notes.length; i++) {
        (function (n, i2) {
          setTimeout(function () { tone(n, 0.45, 'triangle', 0.3); }, i2 * 120);
        })(notes[i], i);
      }
    },
    /* A sad descending buzz for a collapse / game over. */
    fail: function () {
      if (!enabled) return;
      tone(220, 0.5, 'sawtooth', 0.18, 90);
      noise(0.4, 0.2, 300);
    },
    /* A click when placing or selecting a part. */
    click: function () {
      if (!enabled) return;
      tone(700, 0.05, 'square', 0.1, 500);
    },
    /* A whoosh for wind and thrusters. */
    whoosh: function () {
      if (!enabled) return;
      noise(0.5, 0.22, 1200, 'bandpass');
    },
    /* A deep boom for the iron ball and explosions. */
    boom: function () {
      if (!enabled) return;
      tone(60, 0.5, 'sine', 0.5, 30);
      noise(0.35, 0.35, 250);
    },
    /* A soft pop when a balloon is attached. */
    pop: function () {
      if (!enabled) return;
      tone(500, 0.09, 'sine', 0.2, 900);
    },
  };
})();
