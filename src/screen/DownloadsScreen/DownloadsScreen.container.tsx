/* eslint-disable max-len */
import {
  completeHandler,
  createDownloadTask,
  DownloadTask,
} from '@kesha-antonov/react-native-background-downloader';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useConfigContext } from 'Context/ConfigContext';
import { Directory, File } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import { PLAYER_SCREEN } from 'Navigation/navigationRoutes';
import { useCallback, useEffect, useRef } from 'react';
import NotificationStore from 'Store/Notification.store';
import RouterStore from 'Store/Router.store';
import { DownloadFilmInterface } from 'Type/DownloadFile.interface';
import { FilmInterface } from 'Type/Film.interface';
import { FilmVideoInterface } from 'Type/FilmVideo.interface';
import { FilmVoiceInterface } from 'Type/FilmVoice.interface';
import { TaskIdStorage } from 'Util/Download';
import { getFileDestination, loadDownloadedFilms } from 'Util/Download/library';
import { navigate } from 'Util/Navigation';
import { queryKeys } from 'Util/Query';

import { DownloadsScreenComponent } from './DownloadsScreen.component';
import { DownloadsScreenComponent as DownloadsScreenComponentTV } from './DownloadsScreen.component.atv';

export const DownloadsScreenContainer = () => {
  const { isTV, downloadsPath } = useConfigContext();
  const queryClient = useQueryClient();
  const completeTimeoutRef = useRef<number | null>(null);
  const downloadsQueryKey = queryKeys.downloads(downloadsPath);

  useEffect(() => () => {
    if (completeTimeoutRef.current) {
      clearTimeout(completeTimeoutRef.current);
    }
  }, []);

  const { data: downloadedFilms = [], isLoading, refetch: scanFiles } = useQuery({
    queryKey: downloadsQueryKey,
    queryFn: () => loadDownloadedFilms(downloadsPath),
  });

  /** Patches the cached list after a task's own state changed, without a full rescan */
  const updateDownloadedFilms = useCallback(
    (updater: (films: DownloadFilmInterface[]) => DownloadFilmInterface[]) => {
      queryClient.setQueryData<DownloadFilmInterface[]>(
        queryKeys.downloads(downloadsPath),
        (prev) => (prev ? updater(prev) : prev)
      );
    },
    [queryClient, downloadsPath]
  );

  const handleVideoSelect = useCallback((film: FilmInterface, video: FilmVideoInterface, voice: FilmVoiceInterface, quality?: string) => {
    RouterStore.pushData(PLAYER_SCREEN, {
      video,
      film,
      voice,
      isOffline: true,
      quality,
    });

    navigate(PLAYER_SCREEN);
  }, []);

  const deleteFile = useCallback((task: DownloadTask) => {
    const destination = getFileDestination(task);
    if (!destination) {
      NotificationStore.displayError('Destination not found');

      return;
    }

    try {
      const file = new File(`file://${destination}`);

      if (file.exists) {
        file.delete();
      }
    } catch (e) {
      NotificationStore.displayError(e as Error);
    }
  }, []);

  const completeTask = useCallback((task: DownloadTask) => {
    const destination = getFileDestination(task);

    // The file is whole now, so a rescan may offer it for playback
    if (destination) {
      TaskIdStorage.setComplete(destination);
    }

    if (completeTimeoutRef.current) {
      clearTimeout(completeTimeoutRef.current);
    }

    completeTimeoutRef.current = setTimeout(() => {
      scanFiles();
    }, 100);
  }, [scanFiles]);

  const toggleTask = useCallback(async (taskId: string, isActive: boolean) => {
    const task = downloadedFilms.flatMap(film => film.tasks).find((tsk) => tsk.id === taskId);
    if (!task) {
      return;
    }

    try {
      if (isActive) {
        await task.resume();
      } else {
        await task.pause();
      }
    } catch (e) {
      NotificationStore.displayError(e as Error);

      throw e;
    }
  }, [downloadedFilms]);

  /**
   * Re-create a failed task so it can be run again. The native downloader picks the
   * partial file at the destination back up, so this continues from the last byte
   * rather than fetching the film again from zero.
   *
   * The returned task is NOT started: `done`/`error`/`progress` hold a single
   * handler each, so the caller has to attach its own before starting, or an
   * immediate failure would land on a task nothing is listening to.
   */
  const restartTask = useCallback((task: DownloadTask) => {
    const destination = getFileDestination(task);
    if (!destination) {
      NotificationStore.displayError('Destination not found');

      return null;
    }

    try {
      const mapping = TaskIdStorage.load();
      const taskInfo = mapping[destination];

      if (!taskInfo) {
        NotificationStore.displayError('Task info not found');

        return null;
      }

      const newTask = createDownloadTask({
        id: task.id,
        url: taskInfo.url,
        destination: taskInfo.destination,
        metadata: task.metadata,
      });

      updateDownloadedFilms(prev => prev.map(film => ({
        ...film,
        tasks: film.tasks.map(ft => ft.id === task.id ? newTask : ft),
      })));

      return newTask;
    } catch (e) {
      console.warn('Failed to start task', e);

      return null;
    }
  }, [updateDownloadedFilms]);

  const deleteTask = useCallback(async (task: DownloadTask, isRefresh: boolean = true) => {
    const destination = getFileDestination(task);
    if (!destination) {
      NotificationStore.displayError('Destination not found');

      return;
    }

    await task.stop();
    await completeHandler(task.id);
    TaskIdStorage.clear(destination);
    deleteFile(task);

    if (isRefresh) {
      completeTask(task);
    }
  }, [deleteFile, completeTask]);

  const deleteFilm = useCallback(async (item: DownloadFilmInterface) => {
    const { tasks, folder: destination } = item;

    for (const task of tasks) {
      await deleteTask(task, false);
    }

    try {
      const folder = new Directory(`file://${destination}`);

      if (folder.exists) {
        folder.delete();
      }
    } catch (e) {
      NotificationStore.displayError(e as Error);
    }

    scanFiles();
  }, [scanFiles, deleteTask]);

  const openFolder = useCallback(async (_folderPath: string) => {
    IntentLauncher.startActivityAsync(
      'android.intent.action.VIEW_DOWNLOADS'
    );
  }, []);

  const handleRefresh = useCallback(async (isRefresh: boolean) => {
    if (!isRefresh) {
      return;
    }

    scanFiles();
  }, [scanFiles]);

  const containerProps = {
    downloadedFilms,
    isLoading,
    handleVideoSelect,
    restartTask,
    deleteTask,
    deleteFilm,
    openFolder,
    handleRefresh,
    completeTask,
    toggleTask,
  };

  return isTV ? <DownloadsScreenComponentTV { ...containerProps } /> : <DownloadsScreenComponent { ...containerProps } />;
};

export default DownloadsScreenContainer;