import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isDetailsFresh, toProgramDetails } from 'Util/TvChannels/details';

test('film page becomes compact launcher details', () => {
  const details = toProgramDetails({
    originalTitle: 'Oppenheimer',
    releaseDate: '21 июля 2023 года',
    countries: [{ name: 'США', link: '' }, { name: 'Великобритания', link: '' }],
    genres: [{ name: 'Драмы', link: '' }, { name: 'Исторические', link: '' }],
    duration: '3ч 0мин.',
    age: '18+ только для взрослых',
    ratings: [
      { name: 'IMDb', text: 'IMDb: 8.30 (900 000)', rating: 8.3, votes: 900000 },
      { name: 'Кинопоиск', text: 'Кинопоиск: 8.0 (500 000)', rating: 8, votes: 500000 },
    ],
    mainRating: { name: 'Rezka', text: '8.6 (1000)', rating: 8.6, votes: 1000 },
    description: '  История физика Роберта Оппенгеймера…  ',
    directors: [{ name: 'Кристофер Нолан', photo: '' }],
    actors: [
      { name: 'Киллиан Мёрфи', photo: '' },
      { name: 'Эмили Блант', photo: '' },
      { name: 'Мэтт Деймон', photo: '' },
      { name: 'Роберт Дауни мл.', photo: '' },
      { name: 'Флоренс Пью', photo: '' },
    ],
    seriesInfo: undefined,
  });

  assert.deepEqual(details, {
    originalTitle: 'Oppenheimer',
    year: '2023',
    countries: ['США', 'Великобритания'],
    genres: ['Драмы', 'Исторические'],
    duration: '3ч 0мин.',
    age: '18+',
    ratings: [
      { name: 'IMDb', value: '8.3' },
      { name: 'КП', value: '8.0' },
      { name: 'rezka', value: '8.6' },
    ],
    plot: 'История физика Роберта Оппенгеймера…',
    directors: ['Кристофер Нолан'],
    actors: ['Киллиан Мёрфи', 'Эмили Блант', 'Мэтт Деймон', 'Роберт Дауни мл.'],
  });
});

test('missing fields are left out', () => {
  assert.deepEqual(
    toProgramDetails({ ratings: [{ name: 'IMDb', text: '', rating: 0, votes: 0 }], duration: '0м' }),
    {}
  );
});

test('cached details expire after a week', () => {
  const now = Date.UTC(2026, 9, 30);

  assert.equal(isDetailsFresh({ at: now - 1000, details: {} }, now), true);
  assert.equal(isDetailsFresh({ at: now - 8 * 24 * 3600 * 1000, details: {} }, now), false);
  assert.equal(isDetailsFresh(null, now), false);
});
