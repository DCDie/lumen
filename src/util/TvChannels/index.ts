import { APP_HOME_DEEP_LINK, buildFilmDeepLink, parseDeepLink } from 'Api/linking';
import { ApiInterface } from 'Api/type';
import { getGlobalConfig } from 'Context/ConfigContext';
import { t } from 'i18n/translate';
import {
  reactNativeTvChannels,
  TvChannelSpec,
  TvProgramSpec,
  TvProgramType,
} from 'Modules/react-native-tv-channels';
import { FilmCardInterface } from 'Type/FilmCard.interface';
import { FilmType } from 'Type/FilmType.type';
import { MenuItemInterface } from 'Type/MenuItem.interface';
import { getLocalHistory } from 'Util/LocalLibrary';
import { storage } from 'Util/Storage';

import { CachedDetails, isDetailsFresh, toProgramDetails } from './details';

// versioned: a new key makes upgraded installs sync at once (v3: categories show hot new releases)
export const TV_CHANNELS_LAST_SYNC = 'TV_CHANNELS_LAST_SYNC_V3';

/**
 * A home tab page holds ~36 films, so this takes the page whole in practice and
 * only guards against a provider that returns a much longer one - every card is a
 * provider row plus a poster the launcher downloads and caches.
 */
export const TV_CHANNEL_PROGRAMS_LIMIT = 50;

/** Channels are rebuilt at most this often, see {@link syncTvChannels}. */
export const TV_CHANNELS_SYNC_INTERVAL = 1000 * 60 * 60 * 4; // 4 hours

/** How often the background job refreshes the channels with the app closed. */
export const TV_CHANNELS_SYNC_JOB_INTERVAL_MINUTES = 4 * 60;

/**
 * Namespaced so a channel is never confused with one published under a different
 * scheme later on - the id is permanent for as long as the channel exists.
 */
const CHANNEL_PROVIDER_ID_PREFIX = 'home:';

/**
 * Series get the `tv_series` card treatment (the launcher labels them differently
 * and may show episode info); everything else is presented as a movie. Cartoons and
 * anime are not split any further because the category alone does not say whether a
 * given entry is a film or a show.
 */
const getProgramType = (type: FilmType): TvProgramType => (
  type === FilmType.SERIES || type === FilmType.TV_SHOW ? 'tv_series' : 'movie'
);

const toProgramSpec = (film: FilmCardInterface): TvProgramSpec => ({
  // the film id is what the site keys on; the link is a fallback for the rare card
  // that comes without one, and it is unique for the same reason
  providerId: film.id || film.link,
  title: film.title,
  intentUri: buildFilmDeepLink(film.link),
  description: film.subtitle || undefined,
  posterArtUri: film.poster || undefined,
  type: getProgramType(film.type),
  posterArtAspectRatio: 'movie_poster',
});

/** The home tab the CinemaHome launcher shows as "Hot new releases"; it gets card details. */
const DETAILED_HOME_TAB = 'slider';

/** The site's latest additions, which the hot new releases rows go on with past their end. */
const LATEST_HOME_TAB = 'new';

/**
 * Rows by section of the site: the "Hot new releases" home tab narrowed to one section (the same
 * sorting the app offers on that tab), shown by the CinemaHome launcher under the home tabs.
 */
const CATEGORY_CHANNELS = [
  { id: 'films', sort: 'films', title: 'Films' as const },
  { id: 'series', sort: 'series', title: 'Series' as const },
  { id: 'cartoons', sort: 'mulfilms', title: 'Multfilms' as const },
  { id: 'animation', sort: 'anime', title: 'Anime' as const },
];

const CATEGORY_PROVIDER_ID_PREFIX = 'cat:';

/** A card with its film page link, which the details are loaded from. */
interface ProgramEntry {
  program: TvProgramSpec;
  link: string;
}

const buildCategorySpec = async (
  service: ApiInterface,
  category: typeof CATEGORY_CHANNELS[number]
): Promise<{ spec: TvChannelSpec; entries: ProgramEntry[] }> => {
  // a fresh menu item each time: sorting writes into its variables
  const hot = service.getHomeMenu().find(({ id }) => id === DETAILED_HOME_TAB);

  if (!hot) {
    throw new Error('no hot new releases tab');
  }

  const { films } = await service.getHomeMenuFilms(hot, 1, category.sort);
  const entries = films
    .filter(({ link }) => !!link)
    .slice(0, TV_CHANNEL_PROGRAMS_LIMIT)
    .map((film) => ({ program: toProgramSpec(film), link: film.link }));

  return {
    spec: {
      providerId: `${CATEGORY_PROVIDER_ID_PREFIX}${category.id}`,
      displayName: t(category.title),
      appLinkIntentUri: APP_HOME_DEEP_LINK,
      programs: entries.map(({ program }) => program),
    },
    entries,
  };
};

const DETAILS_KEY_PREFIX = 'TV_DETAILS:';

/** Only the first cards of a row get details: those are the ones on screen, and each costs a page load. */
const DETAILS_PER_CHANNEL = 20;

/**
 * Film pages loaded per sync: none for now. These loads go out with the signed-in session, and a
 * first sync of ~130 pages got the session blocked by the site ("You are blocked", HTTP 403 on
 * every page). Cached details keep being published; the launcher asks for the rest one card at a
 * time, when focus rests on it (loadProgramDetails).
 */
const DETAILS_PAGE_BUDGET = 0;

/** Pause between two film page loads. */
const DETAILS_PAGE_GAP_MS = 1500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const detailsKey = (link: string) => `${DETAILS_KEY_PREFIX}${toHostlessLink(link)}`;

const cachedDetails = (link: string): CachedDetails | null => (
  storage.getMiscStorage().load<CachedDetails>(detailsKey(link))
);

const fetchDetails = async (
  service: ApiInterface,
  link: string,
  cached: CachedDetails | null
): Promise<string | undefined> => {
  const store = storage.getMiscStorage();
  const key = detailsKey(link);

  try {
    const film = await service.getFilm(link);

    if (!film) {
      return cached ? JSON.stringify(cached.details) : undefined;
    }

    const details = toProgramDetails(film);

    store.save(key, { at: Date.now(), details } as CachedDetails);

    return JSON.stringify(details);
  } catch {
    // an outdated description beats none
    return cached ? JSON.stringify(cached.details) : undefined;
  }
};

/** Film pages for the continue row alone, synced every time the app goes to the background. */
const CONTINUE_DETAILS_PAGE_BUDGET = 0;

let detailsBudget = DETAILS_PAGE_BUDGET;

// The rows of a sync are built in parallel; their page loads still go one at a time.
let pageQueue: Promise<unknown> = Promise.resolve();

const enqueuePage = <T>(task: () => Promise<T>): Promise<T> => {
  const run = pageQueue.then(task, task);

  pageQueue = run.catch(() => undefined);

  return run;
};

const setDetails = (entry: ProgramEntry, details: string) => {
  entry.program.details = details;
  entry.program.longDescription = (JSON.parse(details) as { plot?: string }).plot;
};

/**
 * Fills in `details` (and the plot as the long description) for the first cards of each row:
 * from the cache when fresh, otherwise from the film page, one at a time, within the sync's budget.
 * Cards past the budget keep stale details or none until a later sync.
 */
const attachDetails = async (service: ApiInterface, rows: ProgramEntry[][]): Promise<void> => {
  const now = Date.now();
  const toFetch: { entry: ProgramEntry; cached: CachedDetails | null }[] = [];

  rows.flatMap((entries) => entries.slice(0, DETAILS_PER_CHANNEL)).forEach((entry) => {
    const cached = cachedDetails(entry.link);

    if (cached) {
      setDetails(entry, JSON.stringify(cached.details));
    }

    if (!isDetailsFresh(cached, now)) {
      toFetch.push({ entry, cached });
    }
  });

  for (const { entry, cached } of toFetch) {
    if (detailsBudget <= 0) {
      break;
    }

    detailsBudget -= 1;

    const details = await enqueuePage(async () => {
      const result = await fetchDetails(service, entry.link, cached);

      await sleep(DETAILS_PAGE_GAP_MS);

      return result;
    });

    if (details) {
      setDetails(entry, details);
    }
  }
};

/**
 * Details of the one card the CinemaHome launcher asks about when focus rests on it: from the
 * cache when fresh, otherwise from its film page. Stored on the card's programs either way, and an
 * empty answer still ends the launcher's wait.
 */
export const loadProgramDetails = async (service: ApiInterface, intentUri: string): Promise<void> => {
  const target = parseDeepLink(intentUri);
  const link = target?.kind === 'navigate' ? target.params.link : undefined;
  let details: string | undefined;

  if (link) {
    const cached = cachedDetails(link);

    details = cached && isDetailsFresh(cached, Date.now())
      ? JSON.stringify(cached.details)
      : await enqueuePage(() => fetchDetails(service, link, cached));
  }

  const plot = details ? (JSON.parse(details) as { plot?: string }).plot : undefined;

  await reactNativeTvChannels.publishProgramDetails(intentUri, details ?? '', plot);
};

/**
 * Page [page] of a home tab or section row, appended to its channel when the launcher scrolls to the
 * end of the row (the sync publishes page 1 only). "Hot new releases" is a single short list, so its
 * rows go on with the latest additions (of the same section), page [page] - 1 of them. Cached details
 * come along; the rest load on focus. Resolves to how many cards were added: 0 once the row has run out.
 */
export const loadMorePrograms = async (service: ApiInterface, providerId: string, page: number): Promise<number> => {
  const menu = service.getHomeMenu();
  const latest = menu.find(({ id }) => id === LATEST_HOME_TAB);
  const category = CATEGORY_CHANNELS.find(({ id }) => `${CATEGORY_PROVIDER_ID_PREFIX}${id}` === providerId);
  const menuItem = menu.find(({ id }) => `${CHANNEL_PROVIDER_ID_PREFIX}${id}` === providerId);
  let films: FilmCardInterface[] = [];

  if (category || menuItem?.id === DETAILED_HOME_TAB) {
    if (latest) {
      films = (await service.getHomeMenuFilms(latest, page - 1, category?.sort)).films;
    }
  } else if (menuItem) {
    films = (await service.getHomeMenuFilms(menuItem, page)).films;
  }

  const entries = films
    .filter(({ link }) => !!link)
    .map((film) => ({ program: toProgramSpec(film), link: film.link }));

  if (!entries.length) {
    return 0;
  }

  detailsBudget = 0;
  await attachDetails(service, [entries]);

  return reactNativeTvChannels.appendPrograms(providerId, entries.map(({ program }) => program));
};

const buildChannelSpec = async (
  service: ApiInterface,
  menuItem: MenuItemInterface
): Promise<TvChannelSpec> => {
  const { films } = await service.getHomeMenuFilms(menuItem, 1);
  const entries = films
    // a card with no link has nothing to open, and the launcher would still show it
    .filter(({ link }) => !!link)
    .slice(0, TV_CHANNEL_PROGRAMS_LIMIT)
    .map((film) => ({ program: toProgramSpec(film), link: film.link }));

  if (menuItem.id === DETAILED_HOME_TAB) {
    await attachDetails(service, [entries]);
  }

  return {
    providerId: `${CHANNEL_PROVIDER_ID_PREFIX}${menuItem.id}`,
    displayName: menuItem.title,
    // there is no way to preselect a home tab from outside, so the logo just opens
    // the app on whichever tab it was left on
    appLinkIntentUri: APP_HOME_DEEP_LINK,
    programs: entries.map(({ program }) => program),
  };
};

const buildCategorySpecWithDetails = async (
  service: ApiInterface,
  category: typeof CATEGORY_CHANNELS[number]
): Promise<TvChannelSpec> => {
  const { spec, entries } = await buildCategorySpec(service, category);

  await attachDetails(service, [entries]);

  return spec;
};

/** Provider id of the row with films the user started but has not finished. */
export const CONTINUE_CHANNEL_ID = 'continue';

/** The site's "continue" page lists ~20 titles per page; one page is what the row shows. */
export const CONTINUE_PROGRAMS_LIMIT = 20;

interface ContinueCandidate {
  id: string;
  link: string;
  title: string;
  poster?: string;
  info?: string;
}

/**
 * Unfinished titles, newest first: the account's history from the site when signed in
 * (the same list as the Recent screen, where finished rows are marked), the device
 * history otherwise.
 */
const getContinueCandidates = async (service: ApiInterface): Promise<ContinueCandidate[]> => {
  const { isLocalLibrary } = getGlobalConfig();

  if (service.isSignedIn() && !isLocalLibrary) {
    const { items } = await service.getRecent(1, { isRefresh: true });

    // A series row is marked watched once its current episode is finished, while the
    // site still offers the next ones ("смотреть ещё 1 серию") - that is exactly what
    // the user is in the middle of, so it stays. Only finished titles with nothing new go.
    return items
      .filter(({ isWatched, additionalInfo, link }) => (!isWatched || !!additionalInfo) && !!link)
      .map(({ id, link, name, image, info, additionalInfo }) => ({
        id,
        link,
        title: name,
        poster: image,
        info: [info, additionalInfo].filter(Boolean).join(' · '),
      }));
  }

  return getLocalHistory()
    .filter(({ isWatched, link }) => !isWatched && !!link)
    .map(({ id, link, title, poster, voiceTitle, seasonId, episodeId }) => ({
      id,
      link,
      title,
      poster,
      info: [
        voiceTitle,
        seasonId && episodeId
          ? t('Season {{season}} - Episode {{episode}}', { season: seasonId, episode: episodeId })
          : undefined,
      ].filter(Boolean).join(' - '),
    }));
};

/**
 * The "continue" page links films with the mirror's host, while deep links (like the
 * home tab cards) carry host-less paths - the app prepends whichever mirror is in use.
 */
const toHostlessLink = (link: string): string => link.replace(/^https?:\/\/[^/]+/i, '');

const buildContinueSpec = async (service: ApiInterface): Promise<TvChannelSpec> => {
  const candidates = (await getContinueCandidates(service)).slice(0, CONTINUE_PROGRAMS_LIMIT);
  const programs: TvProgramSpec[] = candidates.map((item) => ({
    // prefixed: the same film may also sit in a home tab channel
    providerId: `${CONTINUE_CHANNEL_ID}:${item.id || item.link}`,
    title: item.title,
    intentUri: buildFilmDeepLink(toHostlessLink(item.link)),
    description: item.info || undefined,
    // history covers come as http://, which the launcher (and Android) refuse to load
    posterArtUri: item.poster ? item.poster.replace(/^http:\/\//i, 'https://') : undefined,
    type: 'movie',
    posterArtAspectRatio: 'movie_poster',
  }));

  await attachDetails(service, [programs.map((program, i) => ({ program, link: candidates[i].link }))]);

  return {
    providerId: CONTINUE_CHANNEL_ID,
    displayName: t('Continue watching row'),
    appLinkIntentUri: APP_HOME_DEEP_LINK,
    programs,
  };
};

/**
 * Refreshes only the "continue watching" row. Cheap (one page of the site), so it is
 * not throttled and runs every time the user leaves the app - the moment the row has
 * most likely changed. An empty history takes the row down instead of leaving it stale.
 */
export const syncContinueChannel = async (service: ApiInterface): Promise<boolean> => {
  if (!reactNativeTvChannels.isSupported()) {
    return false;
  }

  detailsBudget = CONTINUE_DETAILS_PAGE_BUDGET;

  try {
    const spec = await buildContinueSpec(service);
    const channels = await reactNativeTvChannels.getChannels();

    if (spec.programs.length) {
      await reactNativeTvChannels.syncChannels([spec]);
    } else if (channels.some(({ providerId }) => providerId === CONTINUE_CHANNEL_ID)) {
      await reactNativeTvChannels.deleteChannelsExcept(
        channels.map(({ providerId }) => providerId ?? '').filter((id) => id && id !== CONTINUE_CHANNEL_ID)
      );
    }

    return spec.programs.length > 0;
  } catch (error) {
    if (__DEV__) {
      console.warn('Failed to sync the continue watching channel', error);
    }

    return false;
  }
};

const getLastSync = (): number => {
  const value = storage.getMiscStorage().loadString(TV_CHANNELS_LAST_SYNC);

  return value ? Number(value) || 0 : 0;
};

export const isTvChannelsSyncDue = (): boolean => Date.now() - getLastSync() >= TV_CHANNELS_SYNC_INTERVAL;

/**
 * Publishes one recommendations channel per home menu item, each filled with the
 * first page of that tab.
 *
 * Every menu item is fetched, so this is throttled to {@link TV_CHANNELS_SYNC_INTERVAL}
 * unless `force` is passed. It never rejects: a home screen row failing to refresh is
 * not worth surfacing to the user, and the previously published cards stay up.
 *
 * @returns whether anything was published.
 */
export const syncTvChannels = async (
  service: ApiInterface,
  { force = false }: { force?: boolean } = {}
): Promise<boolean> => {
  if (!reactNativeTvChannels.isSupported() || (!force && !isTvChannelsSyncDue())) {
    return false;
  }

  detailsBudget = DETAILS_PAGE_BUDGET;

  try {
    const menuItems = service.getHomeMenu().filter(({ isHidden }) => !isHidden);

    const builds: { providerId: string; build: () => Promise<TvChannelSpec> }[] = [
      { providerId: CONTINUE_CHANNEL_ID, build: () => buildContinueSpec(service) },
      ...menuItems.map((menuItem) => ({
        providerId: `${CHANNEL_PROVIDER_ID_PREFIX}${menuItem.id}`,
        build: () => buildChannelSpec(service, menuItem),
      })),
      ...CATEGORY_CHANNELS.map((category) => ({
        providerId: `${CATEGORY_PROVIDER_ID_PREFIX}${category.id}`,
        build: () => buildCategorySpecWithDetails(service, category),
      })),
    ];

    // One row failing (the site refusing its page, say) must not take the others down;
    // it keeps whatever it showed until a later sync gets through. Built one at a time:
    // fired together the site answers most of them with a 503, and a partial sync is
    // retried on every start - competing with whatever page the user is opening.
    const results: (TvChannelSpec | null)[] = [];

    for (const { build } of builds) {
      results.push(await build().catch((): TvChannelSpec | null => null));
    }
    const failed = builds.filter((_, i) => results[i] === null).map(({ providerId }) => providerId);
    const specs = results
      .filter((spec): spec is TvChannelSpec => spec !== null)
      // an empty channel is worse than no channel: the launcher keeps showing the row
      .filter(({ programs }) => programs.length > 0);

    if (!specs.length) {
      return false;
    }

    await reactNativeTvChannels.syncChannels(specs);

    // menu items only change when the service does, so this is close to a no-op, but
    // it keeps stale rows from lingering on the home screen forever
    await reactNativeTvChannels.deleteChannelsExcept([...specs.map(({ providerId }) => providerId), ...failed]);

    // a partial sync is retried on the next start instead of waiting out the interval
    if (!failed.length) {
      storage.getMiscStorage().saveString(TV_CHANNELS_LAST_SYNC, String(Date.now()));
    }

    return true;
  } catch (error) {
    if (__DEV__) {
      console.warn('Failed to sync the TV recommendations channels', error);
    }

    return false;
  }
};

/**
 * Registers (or drops) the job that refreshes the channels while the app is closed.
 * Both directions are idempotent, so this can just follow the setting.
 */
export const setTvChannelsBackgroundSync = async (isEnabled: boolean): Promise<void> => {
  if (!reactNativeTvChannels.isSupported()) {
    return;
  }

  try {
    if (isEnabled) {
      await reactNativeTvChannels.scheduleBackgroundSync(TV_CHANNELS_SYNC_JOB_INTERVAL_MINUTES);
    } else {
      await reactNativeTvChannels.cancelBackgroundSync();
    }
  } catch (error) {
    if (__DEV__) {
      console.warn('Failed to update the TV recommendations channels background sync', error);
    }
  }
};

/** Drops every published channel and lets the next sync start from scratch. */
export const removeTvChannels = async (): Promise<void> => {
  if (!reactNativeTvChannels.isSupported()) {
    return;
  }

  try {
    await reactNativeTvChannels.deleteAllChannels();

    storage.getMiscStorage().remove(TV_CHANNELS_LAST_SYNC);
  } catch (error) {
    if (__DEV__) {
      console.warn('Failed to remove the TV recommendations channels', error);
    }
  }
};

/**
 * Walks the published channels the user has not accepted yet and shows the system
 * dialog for each one. Only the first channel an app publishes appears on the home
 * screen by itself; the rest need this (or a trip to the launcher's "Customize
 * channels" screen).
 *
 * @returns how many channels the user accepted.
 */
export const requestTvChannelsBrowsable = async (): Promise<number> => {
  if (!reactNativeTvChannels.isSupported()) {
    return 0;
  }

  const channels = await reactNativeTvChannels.getChannels();
  let accepted = 0;

  // strictly sequential: the launcher only puts up one dialog at a time
  for (const { id, isBrowsable } of channels) {
    if (isBrowsable) {
      continue;
    }

    if (await reactNativeTvChannels.requestChannelBrowsable(id)) {
      accepted += 1;
    }
  }

  return accepted;
};
