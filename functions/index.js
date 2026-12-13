'use strict';
const { onValueWritten, onValueDeleted } = require('firebase-functions/v2/database');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');

admin.initializeApp();

// Must match the client (index.html): this.DAY_LENGTH = 600 and the clock formula
// dayTime = (0.28 + elapsedSeconds / DAY_LENGTH) mod 1, night = dayTime < 0.25 || dayTime > 0.75,
// morning = 0.27.
const DAY_LENGTH = 600;
const CLOCK_START = 0.28;
const MORNING = 0.27;

// Skips the rest of the night in a room, but only if every player present is asleep.
// Clients cannot write clock/skip (database rules), so this is the only writer.
async function trySkipNight(room) {
  const base = admin.database().ref(`worlds/${room}`);
  const [players, sleeping, created] = await Promise.all([
    base.child('players').get(),
    base.child('sleeping').get(),
    base.child('meta/created').get(),
  ]);
  if (!players.exists() || typeof created.val() !== 'number') return;

  const asleep = sleeping.val() || {};
  const ids = Object.keys(players.val());
  if (ids.length === 0 || !ids.every((id) => asleep[id] === true)) return;

  const result = await base.child('clock/skip').transaction((cur) => {
    const skip = typeof cur === 'number' && Number.isFinite(cur) && cur >= 0 ? cur : 0;
    const elapsed = (Date.now() - created.val()) / 1000 + skip;
    const t = (((CLOCK_START + elapsed / DAY_LENGTH) % 1) + 1) % 1;
    if (t >= 0.25 && t <= 0.75) return undefined; // already day: abort, nothing to skip
    const fraction = t > 0.75 ? 1 - t + MORNING : MORNING - t;
    return skip + fraction * DAY_LENGTH;
  });
  if (result.committed) logger.info('night skipped', { room, skip: result.snapshot.val(), players: ids.length });
}

// someone got into bed
exports.onSleepChange = onValueWritten('/worlds/{room}/sleeping/{uid}', async (event) => {
  if (!event.data.after.exists()) return; // woke up or left: nothing to do
  await trySkipNight(event.params.room);
});

// someone left the room: they may have been the last one awake
exports.onPlayerLeft = onValueDeleted('/worlds/{room}/players/{uid}', async (event) => {
  await trySkipNight(event.params.room);
});
