import assert from 'node:assert/strict';
import test from 'node:test';
import {toSdr} from '../../skills/video-maker/assets/template/tools/hdr';

for (const [transfer, grey, white] of [['arib-std-b67', 0.38, 0.75], ['smpte2084', 0.38, 0.58]] as const) {
  test(`${transfer}: grey card, white and colors land where SDR expects them`, () => {
    const level = (v: number) => toSdr([v, v, v], transfer);
    assert.deepEqual(level(0), [0, 0, 0]);
    assert.ok(Math.abs(level(grey)[0] - 0.42) < 0.03, `grey card at ${level(grey)[0]}`); // ITU-R BT.2408: 38% → 42%
    assert.ok(level(white)[0] > 0.8 && level(white)[0] < 0.95, `white at ${level(white)[0]}`);
    let last = -1;
    for (let v = 0; v <= 1; v += 0.01) {
      const [r, g, b] = level(v);
      assert.ok(r >= last && Math.abs(r - g) < 0.002 && Math.abs(r - b) < 0.002, `at ${v}: ${r} ${g} ${b}`);
      last = r;
    }
    const [r, g, b] = toSdr([0.6, 0.48, 0.42], transfer);
    assert.ok(r > g && g > b, 'skin stays skin');
  });
}
