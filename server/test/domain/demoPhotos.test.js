// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seededRandom } from '../../src/domain/demo.js';
import { demoCarPhotoName, planDemoEventPhotos } from '../../src/domain/demoPhotos.js';

test('a demo car has the photo of its body style and colour, or none', () => {
  for (const [car, name] of /** @type {const} */ ([
    [{ model: 'MX-5', color: 'Red' }, 'car-roadster-red'],
    [{ model: 'Corvette', color: 'Silver' }, 'car-coupe-silver'],
    [{ model: 'GTI', color: 'Gray' }, 'car-hatch-gray'],
    [{ model: 'Model 3 Performance', color: 'White' }, 'car-sedan-white'],
    [{ model: 'F-150', color: 'Red' }, null],
    [{ model: 'Odyssey', color: 'Blue' }, null],
    [{ model: 'MX-5', color: 'Purple' }, null],
    [{ model: 'toString', color: 'Red' }, null],
  ])) {
    assert.equal(demoCarPhotoName(car), name, `${car.model} ${car.color}`);
  }
});

test('event photos of a car are tagged with a driver of such a car, and scenes fill up', () => {
  const entries = [
    { id: 1, model: 'GR86', color: 'Red' }, // like event-action-01
    { id: 2, model: 'Corvette', color: 'Red' }, // the same look
    { id: 3, model: 'MX-5', color: 'Blue' }, // event-action-02, event-course is a blue coupe
    { id: 4, model: 'F-150', color: 'Black' }, // no photo
  ];
  for (let seed = 1; seed <= 20; seed++) {
    const plan = planDemoEventPhotos(seededRandom(seed), entries, 4);
    assert.equal(plan.length, 4);
    assert.equal(new Set(plan.map((p) => p.photo.name)).size, 4, 'no photo twice');
    for (const { photo, participantIds } of plan) {
      if (photo.car === null) {
        assert.deepEqual(participantIds, []);
        continue;
      }
      assert.equal(participantIds.length, 1);
      const entry = entries.find((e) => e.id === participantIds[0]);
      assert.ok(entry);
      assert.equal(demoCarPhotoName(entry), demoCarPhotoName(photo.car));
    }
    assert.ok(plan.filter((p) => p.photo.car === null).length <= 2);
  }
});

test('with no car that has a photo, an event gets only the photos of no one car', () => {
  const plan = planDemoEventPhotos(seededRandom(3), [{ id: 9, model: 'F-150', color: 'Red' }], 6);
  assert.equal(plan.length, 2);
  assert.ok(plan.every((p) => p.photo.car === null && p.participantIds.length === 0));
  assert.deepEqual(planDemoEventPhotos(seededRandom(3), [], 0), []);
});
