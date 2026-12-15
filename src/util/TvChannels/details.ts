import { FilmInterface } from 'Type/Film.interface';

/**
 * What the CinemaHome launcher shows about a card besides its poster: the expanded
 * card and the details window. Published as JSON in the program's internal provider
 * data; the film page is the only place that has it, and the launcher cannot load
 * the site itself (it is behind the bot check).
 */
export interface ProgramDetails {
  originalTitle?: string;
  year?: string;
  countries?: string[];
  genres?: string[];
  duration?: string;
  age?: string;
  ratings?: { name: string; value: string }[];
  plot?: string;
  directors?: string[];
  actors?: string[];
}

export interface CachedDetails {
  at: number;
  details: ProgramDetails;
}

/** Ratings and plots barely change; a week keeps a re-sync down to the new cards. */
export const DETAILS_TTL = 7 * 24 * 3600 * 1000;

const MAX_ACTORS = 4;

const RATING_NAMES: Record<string, string> = { 'Кинопоиск': 'КП', 'Rezka': 'rezka' };

const names = (items?: { name: string }[]): string[] | undefined => {
  const list = (items ?? []).map(({ name }) => name.trim()).filter(Boolean);

  return list.length ? list : undefined;
};

export const toProgramDetails = (film: Partial<FilmInterface>): ProgramDetails => {
  const ratings = [...(film.ratings ?? []), ...(film.mainRating ? [film.mainRating] : [])]
    .filter(({ name, rating }) => !!name && rating > 0)
    .map(({ name, rating }) => ({ name: RATING_NAMES[name.trim()] ?? name.trim(), value: rating.toFixed(1) }));

  const details: ProgramDetails = {
    originalTitle: film.originalTitle?.trim() || undefined,
    year: film.releaseDate?.match(/\d{4}/)?.[0],
    countries: names(film.countries),
    genres: names(film.genres),
    // formatDuration turns a missing time into "0м"
    duration: film.duration && !/^0\D/.test(film.duration.trim()) ? film.duration.trim() : undefined,
    age: film.age?.match(/\d+\+/)?.[0],
    ratings: ratings.length ? ratings : undefined,
    plot: film.description?.trim() || undefined,
    directors: names(film.directors),
    actors: names(film.actors)?.slice(0, MAX_ACTORS),
  };

  return Object.fromEntries(
    Object.entries(details).filter(([, value]) => value !== undefined)
  ) as ProgramDetails;
};

export const isDetailsFresh = (cached: CachedDetails | null, now: number): boolean => (
  !!cached && now - cached.at < DETAILS_TTL
);
