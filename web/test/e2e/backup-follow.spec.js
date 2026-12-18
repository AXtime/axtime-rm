// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from './fixtures.js';

// A page that moved here from the other computer of a pair (phase 12, P12.9b): the pass and the
// note leave the address, and stay out of it once the router starts.
test('arriving from the other computer: "Switched" note, pass out of the address', async ({
  page,
}) => {
  await page.goto('/?handoff=not.valid&switched=Spare%20laptop');
  await expect(page.getByText('Switched to the backup computer (Spare laptop).')).toBeVisible();
  await expect(page).not.toHaveURL(/handoff|switched/);
});
