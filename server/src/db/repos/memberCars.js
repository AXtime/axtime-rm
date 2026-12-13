// SPDX-License-Identifier: AGPL-3.0-only
import { carKey } from '../../domain/members/merge.js';

/** @typedef {import('../../domain/members/merge.js').MemberCar} MemberCar */

/** @param {import('../sqlite.js').Db} db */
export function memberCarsRepo(db) {
  return {
    /** @param {number} memberId @returns {MemberCar[]} */
    list(memberId) {
      return db
        .prepare(
          `SELECT year, make, model, color, description, photo_id FROM member_cars
           WHERE member_id = ? ORDER BY sort_order, id`,
        )
        .all(memberId)
        .map((row) => ({
          year: row.year === null ? null : Number(row.year),
          make: String(row.make),
          model: String(row.model),
          color: String(row.color),
          description: String(row.description),
          photoId: row.photo_id === null ? null : Number(row.photo_id),
        }));
    },

    /**
     * The member's car that matches this one (`carKey`), or null.
     * @param {number} memberId
     * @param {Pick<MemberCar, 'year' | 'make' | 'model' | 'color'>} car
     * @returns {{ id: number, photoId: number | null } | null}
     */
    find(memberId, car) {
      const key = carKey(car);
      const row = db
        .prepare(
          'SELECT id, year, make, model, color, photo_id FROM member_cars WHERE member_id = ?',
        )
        .all(memberId)
        .find(
          (r) =>
            carKey({
              year: r.year === null ? null : Number(r.year),
              make: String(r.make),
              model: String(r.model),
              color: String(r.color),
            }) === key,
        );
      if (!row) return null;
      return { id: Number(row.id), photoId: row.photo_id === null ? null : Number(row.photo_id) };
    },

    /** Forgets a saved car photo on whichever car holds it. @param {number} photoId */
    clearPhoto(photoId) {
      db.prepare('UPDATE member_cars SET photo_id = NULL WHERE photo_id = ?').run(photoId);
    },

    /** @param {number} carId @param {number | null} photoId */
    setPhoto(carId, photoId) {
      db.prepare('UPDATE member_cars SET photo_id = ? WHERE id = ?').run(photoId, carId);
    },

    /**
     * Replace a member's cars; list order is kept.
     * @param {number} memberId
     * @param {readonly MemberCar[]} cars
     */
    replaceAll(memberId, cars) {
      db.transaction(() => {
        // A saved car photo stays with its car: the one with the same year, make, model and
        // color, or else, for a car edited in place (a typo fixed, a repaint), the car in the
        // same place in the list whose old identity is gone. The form never sends photo ids, so
        // they can't point at another club's photo.
        const before = this.list(memberId);
        /** @type {Map<string, number>} */
        const photos = new Map();
        for (const car of before) {
          if (car.photoId != null) photos.set(carKey(car), car.photoId);
        }
        const newKeys = new Set(cars.map((car) => carKey(car)));
        /** @type {(number | null)[]} */
        const byPlace = before.map((car) =>
          car.photoId != null && !newKeys.has(carKey(car)) ? car.photoId : null,
        );
        db.prepare('DELETE FROM member_cars WHERE member_id = ?').run(memberId);
        const insert = db.prepare(
          `INSERT INTO member_cars (member_id, year, make, model, color, description, sort_order,
             photo_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        cars.forEach((car, i) => {
          const key = carKey(car);
          const photoId =
            photos.get(key) ??
            (before.some((b) => carKey(b) === key) ? null : (byPlace[i] ?? null));
          photos.delete(key);
          byPlace[i] = null;
          insert.run(
            memberId,
            car.year,
            car.make,
            car.model,
            car.color,
            car.description,
            i,
            photoId,
          );
        });
      });
    },
  };
}
