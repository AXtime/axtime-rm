// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  carColorsOf,
  DEFAULT_CAR_COLORS,
  findCarColor,
  normalizeCarColors,
} from '../../../src/domain/clubs/carColors.js';

describe('carColorsOf', () => {
  it('gives the standard list when the club has none', () => {
    assert.deepEqual(carColorsOf({ settings: {} }), DEFAULT_CAR_COLORS);
    assert.deepEqual(carColorsOf({ settings: { carColors: [] } }), DEFAULT_CAR_COLORS);
  });

  it('gives the club’s own list', () => {
    const own = [{ name: 'Teal', hex: '#008080' }];
    assert.deepEqual(carColorsOf({ settings: { carColors: own } }), own);
  });

  it('falls back to the standard list when the stored list is damaged', () => {
    const bad = [{ name: 'Teal', hex: 'teal' }];
    assert.deepEqual(carColorsOf({ settings: { carColors: bad } }), DEFAULT_CAR_COLORS);
  });

  it('returns a copy the caller may change', () => {
    const list = carColorsOf({ settings: {} });
    list[0].name = 'Changed';
    assert.equal(DEFAULT_CAR_COLORS[0].name, 'White');
  });
});

describe('normalizeCarColors', () => {
  it('trims, drops blanks and repeats ignoring case, and lowercases hex', () => {
    assert.deepEqual(
      normalizeCarColors([
        { name: '  Dark   blue ', hex: '#00008B' },
        { name: '', hex: '#ffffff' },
        { name: 'dark blue', hex: '#000080' },
        { name: 'Red', hex: '#ff0000' },
      ]),
      [
        { name: 'Dark blue', hex: '#00008b' },
        { name: 'Red', hex: '#ff0000' },
      ],
    );
  });
});

describe('findCarColor', () => {
  const colors = [
    { name: 'Red', hex: '#c62828' },
    { name: 'Gray', hex: '#7a7f87' },
    { name: 'Dark blue', hex: '#00008b' },
  ];
  const cases = [
    ['Red', 'Red'],
    ['  red ', 'Red'],
    ['RED', 'Red'],
    ['grey', 'Gray'],
    ['dark   Blue', 'Dark blue'],
    ['Teal', null],
    ['', null],
    ['   ', null],
    [null, null],
    [undefined, null],
  ];
  for (const [text, want] of cases) {
    it(`finds ${JSON.stringify(want)} for ${JSON.stringify(text)}`, () => {
      assert.equal(findCarColor(text, colors)?.name ?? null, want);
    });
  }

  it('finds "Grey" when the club spells it that way', () => {
    assert.equal(findCarColor('gray', [{ name: 'Grey', hex: '#777777' }])?.name, 'Grey');
  });
});
