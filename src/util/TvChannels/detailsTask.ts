import { DEFAULT_SERVICE, services } from 'Api/index';
import { getGlobalConfig } from 'Context/ConfigContext';
import { reactNativeTvChannels } from 'Modules/react-native-tv-channels';
import NotificationStore from 'Store/Notification.store';

import { loadMorePrograms, loadProgramDetails } from '.';

/** Must match `TASK_KEY` in TvDetailsLiveQuery.kt. */
export const TV_PROGRAM_DETAILS_TASK = 'TvProgramDetails';

const MORE_PREFIX = 'more:';

/** `more:<channel provider id>:<page>`, the provider id itself containing a colon. */
const parseMore = (key: string): { providerId: string; page: number } | null => {
  const i = key.lastIndexOf(':');
  const page = Number(key.slice(i + 1));

  return key.startsWith(MORE_PREFIX) && page > 0 ? { providerId: key.slice(MORE_PREFIX.length, i), page } : null;
};

/**
 * Runs one request of the CinemaHome launcher (see TvDetailsProvider.kt): the details of a card,
 * keyed by its intent URI, or the next page of a row. Headless like the channel sync: module scope
 * only, the app is usually not open. Every path answers, so the launcher never waits out its timeout.
 */
export const tvProgramDetailsTask = async ({ key }: { key: string }): Promise<void> => {
  const { isTV, isConfigured } = getGlobalConfig();
  const more = parseMore(key);
  const answerEmpty = () => (more
    ? reactNativeTvChannels.publishResult(key, '0')
    : reactNativeTvChannels.publishProgramDetails(key, ''));

  if (!isTV || !isConfigured) {
    await answerEmpty();

    return;
  }

  NotificationStore.setSilent(true);

  try {
    if (more) {
      const added = await loadMorePrograms(services[DEFAULT_SERVICE], more.providerId, more.page);

      reactNativeTvChannels.publishResult(key, String(added));
    } else {
      await loadProgramDetails(services[DEFAULT_SERVICE], key);
    }
  } catch {
    await answerEmpty();
  } finally {
    NotificationStore.setSilent(false);
  }
};
