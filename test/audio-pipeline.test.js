"use strict";
// audio-pipeline.js（音量ブースターの DSP ヘルパー）。Web Audio のノードは偽物で、設定した値と接続だけを確かめる。
// cccc 基準: audio-pipeline.js は全関数が low（max <= 5）で、新しいテストは書かない。既存の検証は形だけ整えて残す。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const G = require("./_load-actions");

vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "src", "lib", "audio-pipeline.js"), "utf8"));

const V = G.VolumeBooster;
const { AudioPipeline } = globalThis;

/** @typedef {{type: string, frequency: {value: number}, Q: {value: number}, connectedTo: MockFilterNode | null, connect: (target: MockFilterNode) => void}} MockFilterNode */

/** @returns {MockFilterNode} */
const createFilterNode = () => ({
  type: "lowpass",
  frequency: { value: 350 },
  Q: { value: 1 },
  connectedTo: null,
  connect(target) { this.connectedTo = target; },
});

const param = () => ({
  value: 0.5,
  cancelScheduledValues() {},
  setValueAtTime(value) { this.anchor = value; },
  setTargetAtTime(value) { this.target = value; },
});
const compressor = () => Object.fromEntries(["threshold", "knee", "ratio", "attack", "release"].map((key) => [key, { value: 0 }]));

const createState = () => ({
  ctx: { currentTime: 3 }, gainNode: { gain: param() }, preampNode: { gain: param() },
  nightModeNode: compressor(), antiClipNode: compressor(), ceilingNode: { curve: null },
  bassCutNodes: [createFilterNode(), createFilterNode()],
  eqFilters: Array.from({ length: 10 }, () => ({ gain: param() })),
});

const ALL_ON = { gain: 450, muted: true, nightMode: true, antiClip: true, bassCut: true, eqEnabled: true, eqGains: [20, -20], eqPreamp: 6 };
const ALL_OFF = { ...ALL_ON, muted: false, antiClip: false, nightMode: false, bassCut: false, eqEnabled: false };

describe("applySettings", () => {
  describe("everything on, muted", () => {
    const apply = () => {
      const state = createState();
      const returned = AudioPipeline.applySettings(state, ALL_ON);
      return { state, returned };
    };

    it("returns the gain clamped to the maximum", () => {
      assert.equal(apply().returned, 300);
    });

    it("remembers the clamped percent", () => {
      assert.equal(apply().state.lastSetPercent, 300);
    });

    it("ramps the master gain from its current value to silence while keeping the setting", () => {
      const { gain } = apply().state.gainNode;
      assert.deepStrictEqual({ anchor: gain.anchor, target: gain.target }, { anchor: 0.5, target: 0 });
    });

    it("sets the night mode compressor", () => {
      assert.equal(apply().state.nightModeNode.ratio.value, V.NIGHT_MODE_PRESET.ratio);
    });

    it("sets the anti-clip compressor", () => {
      assert.equal(apply().state.antiClipNode.ratio.value, V.ANTI_CLIP_PRESET.ratio);
    });

    it("installs the output ceiling curve", () => {
      assert.deepStrictEqual(Array.from(apply().state.ceilingNode.curve), [-1, 1]);
    });

    it("sets the bass cut frequency", () => {
      assert.equal(apply().state.bassCutNodes[0].frequency.value, V.BASS_CUT_PRESET.frequency);
    });

    it("sets the equalizer preamp from decibels", () => {
      assert.equal(apply().state.preampNode.gain.target, AudioPipeline.dbToGain(6));
    });

    it("clamps the equalizer bands to the allowed decibels", () => {
      assert.deepStrictEqual(apply().state.eqFilters.slice(0, 2).map((node) => node.gain.target), [12, -12]);
    });
  });

  describe("everything switched off afterwards", () => {
    const applyOff = () => {
      const state = createState();
      AudioPipeline.applySettings(state, ALL_ON);
      AudioPipeline.applySettings(state, ALL_OFF);
      return state;
    };

    it("ramps the master gain to the set volume", () => {
      assert.equal(applyOff().gainNode.gain.target, 3);
    });

    it("removes the output ceiling curve", () => {
      assert.equal(applyOff().ceilingNode.curve, null);
    });

    it("bypasses the night mode compressor", () => {
      assert.equal(applyOff().nightModeNode.ratio.value, V.COMPRESSOR_BYPASS.ratio);
    });

    it("bypasses the anti-clip compressor", () => {
      assert.equal(applyOff().antiClipNode.ratio.value, V.COMPRESSOR_BYPASS.ratio);
    });

    it("bypasses the bass cut", () => {
      assert.equal(applyOff().bassCutNodes[0].frequency.value, V.BASS_CUT_BYPASS.frequency);
    });

    it("returns the preamp to unity", () => {
      assert.equal(applyOff().preampNode.gain.target, 1);
    });

    it("flattens every equalizer band", () => {
      assert.deepStrictEqual(applyOff().eqFilters.map((node) => node.gain.target), Array(10).fill(0));
    });
  });

  it("keeps using the same nodes", () => {
    const state = createState();
    const nodes = { ...state };
    AudioPipeline.applySettings(state, ALL_ON);
    AudioPipeline.applySettings(state, ALL_OFF);
    assert.deepStrictEqual(Object.keys(nodes).filter((key) => state[key] !== nodes[key]), []);
  });
});

describe("createBassCutChain", () => {
  const build = () => {
    const created = [createFilterNode(), createFilterNode()];
    let nextNodeIndex = 0;
    const chain = AudioPipeline.createBassCutChain({ createBiquadFilter: () => created[nextNodeIndex++] });
    return { created, chain };
  };

  it("creates one filter per stage", () => {
    const calls = [];
    AudioPipeline.createBassCutChain({ createBiquadFilter: () => { calls.push(1); return createFilterNode(); } });
    assert.equal(calls.length, V.BASS_CUT_STAGES);
  });

  it("exposes the first and last filters as head and tail", () => {
    const { created, chain } = build();
    assert.deepStrictEqual({ head: chain.head, tail: chain.tail }, { head: created[0], tail: created[1] });
  });

  it("connects the filters in series", () => {
    const { created } = build();
    assert.equal(created[0].connectedTo, created[1]);
  });

  it("starts every filter as a bypassed highpass", () => {
    const { created } = build();
    assert.deepStrictEqual(
      created.map((node) => ({ type: node.type, frequency: node.frequency.value, Q: node.Q.value })),
      created.map(() => ({ type: "highpass", frequency: V.BASS_CUT_BYPASS.frequency, Q: V.BASS_CUT_BYPASS.Q })),
    );
  });
});

describe("applyFilterPreset", () => {
  it("applies the same preset to every filter of the bass cut", () => {
    const nodes = [createFilterNode(), createFilterNode()];
    AudioPipeline.applyFilterPreset(nodes, V.BASS_CUT_PRESET);
    // highpass の Q は dB 指定（Butterworth = -3.0103dB）。値の正は actions-volume.js の BASS_CUT_PRESET。
    assert.deepStrictEqual(nodes.map((node) => ({ frequency: node.frequency.value, Q: node.Q.value })), [
      { frequency: 150, Q: -3.0103 },
      { frequency: 150, Q: -3.0103 },
    ]);
  });
});

describe("connectAudioGraph", () => {
  it("connects the top-level graph in a fixed order", () => {
    const connections = [];
    const node = (name) => ({ name, connect(target) { connections.push(`${name}->${target.name}`); } });
    AudioPipeline.connectAudioGraph({
      source: node("source"),
      eqChain: { head: node("eq-head"), tail: node("eq-tail") },
      nightModeNode: node("night-mode"),
      gainNode: node("gain"),
      bassCutChain: { head: node("bass-cut-head"), tail: node("bass-cut-tail") },
      antiClipNode: node("anti-clip"),
      ceilingNode: node("ceiling"),
      destination: node("destination"),
    });
    assert.deepStrictEqual(connections, [
      "source->eq-head",
      "eq-tail->night-mode",
      "night-mode->gain",
      "gain->bass-cut-head",
      "bass-cut-tail->anti-clip",
      "anti-clip->ceiling",
      "ceiling->destination",
    ]);
  });
});

describe("createOutputCeiling and applyOutputCeiling", () => {
  /** curve の代入回数を数える WaveShaper の代用。 */
  const waveShaper = () => {
    const node = {
      oversample: "",
      writes: 0,
      stored: null,
      get curve() { return this.stored; },
      set curve(value) { this.stored = value; this.writes += 1; },
    };
    return node;
  };
  const create = () => {
    const node = waveShaper();
    return { node, created: AudioPipeline.createOutputCeiling({ createWaveShaper: () => node }) };
  };

  it("creates the node with no oversampling and no curve (pass-through)", () => {
    const { node, created } = create();
    assert.deepStrictEqual({ same: created === node, oversample: created.oversample, curve: created.curve, writes: created.writes },
      { same: true, oversample: "none", curve: null, writes: 1 });
  });

  it("turning it off when it is already off does not write the curve", () => {
    const { created } = create();
    AudioPipeline.applyOutputCeiling(created, false);
    assert.equal(created.writes, 1);
  });

  it("turning it on installs a [-1, 1] Float32Array curve", () => {
    const { created } = create();
    AudioPipeline.applyOutputCeiling(created, true);
    assert.deepStrictEqual({ isFloat32: created.curve instanceof Float32Array, curve: Array.from(created.curve) },
      { isFloat32: true, curve: [-1, 1] });
  });

  it("turning it on twice keeps the same curve without writing again", () => {
    const { created } = create();
    AudioPipeline.applyOutputCeiling(created, true);
    const enabled = created.curve;
    AudioPipeline.applyOutputCeiling(created, true);
    assert.deepStrictEqual({ writes: created.writes, same: created.curve === enabled }, { writes: 2, same: true });
  });

  it("turning it off again removes the curve", () => {
    const { created } = create();
    AudioPipeline.applyOutputCeiling(created, true);
    AudioPipeline.applyOutputCeiling(created, false);
    assert.deepStrictEqual({ curve: created.curve, writes: created.writes }, { curve: null, writes: 3 });
  });

  it("turning it off twice writes only once", () => {
    const { created } = create();
    AudioPipeline.applyOutputCeiling(created, true);
    AudioPipeline.applyOutputCeiling(created, false);
    AudioPipeline.applyOutputCeiling(created, false);
    assert.equal(created.writes, 3);
  });
});
