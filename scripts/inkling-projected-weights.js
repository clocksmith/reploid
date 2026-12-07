import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

export const targets = ['k_proj', 'o_gate_proj', 'o_proj', 'q_proj', 'v_proj'];
const weights = ['k_proj.linear', 'o_proj.gate_proj', 'o_proj.linear', 'q_proj.linear', 'v_proj.linear'];
export const dimensions = 2 * targets.length;
export const sha = value => createHash('sha256').update(value).digest('hex');

// The 24 physical layers share a coefficient per projection and per layer parity.
// A is fixed. Each B has a fixed direction and a trainable signed magnitude.
export function randomWords(seed) {
  let state = seed >>> 0;
  assert(state !== 0);
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

export function makeWeightFactory(manifest, seed) {
  assert.equal(manifest.architecture.numLayers, 24);
  const next = randomWords(seed), header = {}, tensors = [];
  let offset = 0;
  for (let layer = 0; layer < 24; layer++) {
    for (const [m, projection] of targets.entries()) {
      const [out, input] = manifest.tensors[`model.layers.${layer}.self_attn.${weights[m]}.weight`].shape;
      for (const kind of ['A', 'B']) {
        const isA = kind === 'A';
        const length = isA ? input : out, scale = isA ? 1 / Math.sqrt(input) : 1;
        const direction = Float32Array.from({ length }, () => (next() & 1 ? 1 : -1) * scale);
        header[`base_model.model.model.layers.${layer}.self_attn.${projection}.lora_${kind}.weight`] = {
          dtype: 'F32', shape: isA ? [1, input] : [out, 1], data_offsets: [offset, offset + 4 * length] };
        tensors.push({ offset, direction, coefficient: isA ? null : 2 * m + layer % 2 });
        offset += 4 * length;
      }
    }
  }
  const json = JSON.stringify(header);
  const padded = Buffer.from(json.padEnd(Math.ceil(json.length / 8) * 8));
  const size = 8 + padded.length + offset;
  assert(size < 3 * 1024 * 1024, 'Rank-one adapter exceeds the allocation budget');
  return { header, size, render(coefficients) {
    assert.equal(coefficients.length, dimensions);
    assert(coefficients.every(x => Number.isFinite(x) && Math.abs(x) <= 0.25), 'Coefficient outside the frozen trust region');
    const buf = Buffer.allocUnsafeSlow(size);
    buf.writeBigUInt64LE(BigInt(padded.length));
    padded.copy(buf, 8);
    for (const { offset, direction, coefficient } of tensors) {
      const scale = coefficient === null ? 1 : coefficients[coefficient];
      for (let i = 0; i < direction.length; i++) buf.writeFloatLE(scale === 0 ? 0 : direction[i] * scale, 8 + padded.length + offset + 4 * i);
    }
    return buf;
  } };
}

export function checkSensitivity(scores) {
  const { bare, zero, plus, minus, plusRepeat, restored } = scores;
  for (const values of Object.values(scores)) assert(values.length === bare.length && values.every(Number.isFinite));
  const deltas = (a, b) => a.map((v, i) => Math.abs(v - b[i]));
  // Scores are mean NLL per target token, in nats. Zero-delta must reproduce the bare base.
  const noise = Math.max(0, ...deltas(plus, plusRepeat), ...deltas(bare, restored), ...deltas(bare, zero));
  const mean = list => list.reduce((sum, x) => sum + x, 0) / list.length;
  const signal = Math.abs(mean(plus) - mean(minus));
  return { noise, signal, passed: noise <= 0.001 && signal > Math.max(0.0001, 5 * noise) };
}
