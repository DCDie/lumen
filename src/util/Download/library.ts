import { getExistingDownloadTasks } from '@kesha-antonov/react-native-background-downloader';
import { Directory } from 'expo-file-system';
import { t } from 'i18n/translate';
import { DownloadFileInterface, DownloadFilmInterface } from 'Type/DownloadFile.interface';
import { FilmVideoInterface } from 'Type/FilmVideo.interface';
import { FilmVoiceInterface } from 'Type/FilmVoice.interface';

import { formatDestination, getDownloadsDir, TaskIdStorage } from '.';

export const getFileDestination = (task: any): string => {
  return (task.destination ?? task.metadata?.destination ?? task.downloadParams?.destination ?? '') as string;
};

const readStorage = (downloadsPath: string | undefined, liveDestinations: Set<string>): DownloadFileInterface[] => {
  try {
    const downloadsDir = getDownloadsDir(downloadsPath);

    const files: DownloadFileInterface[] = [];
    const mapping = TaskIdStorage.load();

    const scanDirectory = (directory: any) => {
      const contents = directory.list();

      contents.forEach((item: any) => {
        if (item.constructor.name === 'Directory' || item.list) {
          scanDirectory(item);
        } else {
          const destination = formatDestination(item.uri);

          let taskInfo = mapping[destination];
          if (!taskInfo) {
            return;
          }

          // Finished while nothing was listening (the app was restarted mid-download),
          // so the flag was never cleared - the size it was promised says it is whole.
          if (taskInfo.isPartial && !liveDestinations.has(destination)
            && !!taskInfo.bytesExpected && item.size === taskInfo.bytesExpected) {
            TaskIdStorage.setComplete(destination);
            taskInfo = { ...taskInfo, isPartial: false };
          }

          files.push({
            ...taskInfo,
            bytesTotal: item.size,
          });
        }
      });
    };

    scanDirectory(new Directory(`file://${downloadsDir}`));

    return files;
  } catch (error) {
    console.warn('readStorage error:', error);

    return [];
  }
};

const readExistingTasks = async (): Promise<DownloadFileInterface[]> => {
  try {
    const tasks = await getExistingDownloadTasks();

    const files: DownloadFileInterface[] = [];
    const mapping = TaskIdStorage.load();
    tasks.forEach(task => {
      const destination = getFileDestination(task);
      if (!destination) {
        return;
      }

      const taskInfo = mapping[destination];
      if (!taskInfo) {
        return;
      }

      let additionalName = taskInfo.quality;

      if (taskInfo.episodeId && taskInfo.seasonId) {
        additionalName += ` - S${taskInfo.seasonId}E${taskInfo.episodeId}`;
      }

      // The native side only reports `destination` for some of its download
      // mechanisms, and never reports the source url -- both are kept in
      // TaskIdStorage, so put them on the task where the UI can read them.
      task.metadata = {
        ...task.metadata,
        name: additionalName,
        url: taskInfo.url,
        destination: taskInfo.destination,
      };

      files.push({
        ...taskInfo,
        bytesTotal: task.bytesTotal,
        task,
      });
    });

    return files;
  } catch (e) {
    console.warn('getExistingDownloadTasks e', e);

    return [];
  }
};

export const groupDownloadedFiles = (files: DownloadFileInterface[]): DownloadFilmInterface[] => {
  const newDownloadedFiles: Record<string, DownloadFilmInterface> = {};

  files.forEach(file => {
    const filmId = file.film.id;

    // initialize film file
    if (!newDownloadedFiles[filmId]) {
      newDownloadedFiles[filmId] = {
        destination: file.destination,
        folder: file.folder,
        id: filmId,
        film: {
          ...file.film,
          voices: [],
        },
        bytesTotal: 0,
        tasks: [],
      };
    }

    if (file.task) {
      newDownloadedFiles[filmId].tasks.push(file.task);
    }

    if (file.bytesTotal) {
      const bytes = file.bytesTotal;

      if (newDownloadedFiles[filmId].bytesTotal !== undefined && newDownloadedFiles[filmId].bytesTotal !== null) {
        newDownloadedFiles[filmId].bytesTotal += bytes;
      }
    }

    const existingFilm = file.film;

    const fileVoiceId = file.voiceId;
    if (!fileVoiceId) {
      return;
    }

    const existingVoices: FilmVoiceInterface[] = newDownloadedFiles[filmId].film.voices;
    const existingVoiceIndex = existingVoices.findIndex(v => v.id === fileVoiceId);

    if (existingVoiceIndex === -1) {
      const filmVoice = existingFilm.voices?.find(v => v.id === file.voiceId);

      if (!filmVoice) {
        return;
      }

      existingVoices.push({
        ...filmVoice,
        seasons: [],
        video: { streams: [] },
      });
    }

    // A file that is still downloading, or that a failed download left half
    // written, has nothing playable on disk yet
    if (file.task || file.isPartial) {
      return;
    }

    const video: FilmVideoInterface = {
      streams: [{
        quality: file.quality,
        url: file.destination,
      }],
      subtitles: file.subtitles,
    };

    const voice = existingVoices.find(v => v.id === fileVoiceId);
    if (!voice) {
      return;
    }

    if (existingFilm.hasSeasons) {
      const seasonIndex = voice.seasons?.findIndex(s => s.seasonId === file.seasonId) ?? -1;

      if (seasonIndex === -1) {
        voice.seasons?.push({
          name: t('Season {{season}}', { season: file.seasonId }),
          seasonId: file.seasonId ?? '',
          episodes: [{
            name: t('Episode {{episode}}', { episode: file.episodeId }),
            episodeId: file.episodeId ?? '',
            video: video,
          }],
        });
      } else {
        const episodeIndex = voice.seasons![seasonIndex].episodes.findIndex(
          e => e.episodeId === file.episodeId
        );

        if (episodeIndex === -1) {
          voice.seasons![seasonIndex].episodes.push({
            name: t('Episode {{episode}}', { episode: file.episodeId }),
            episodeId: file.episodeId ?? '',
            video: video,
          });
        } else {
          voice.seasons![seasonIndex].episodes[episodeIndex].video?.streams.push(...video.streams);
        }
      }

      voice.seasons?.sort((a, b) => Number(a.seasonId) - Number(b.seasonId));
      voice.seasons?.forEach(season => {
        season.episodes.sort((a, b) => Number(a.episodeId) - Number(b.episodeId));
      });
    } else {
      voice.video?.streams.push(...video.streams);
    }
  });

  const filmFiles = Object.values(newDownloadedFiles);
  const mappedFilmFiles = filmFiles.map(filmFile => ({
    ...filmFile,
    film: {
      ...filmFile.film,
      hasVoices: filmFile.film.voices.length > 1,
    },
  } as DownloadFilmInterface));

  return mappedFilmFiles;
};

/**
 * Everything in the downloads directory the app knows about, grouped per film: finished
 * files as playable voices/episodes, running ones as tasks.
 */
export const loadDownloadedFilms = async (downloadsPath?: string): Promise<DownloadFilmInterface[]> => {
  const tasks = await readExistingTasks();
  const files = readStorage(downloadsPath, new Set(tasks.map(({ destination }) => destination)));

  const merged = [...files];
  tasks.forEach(file => {
    const existingIndex = merged.findIndex(f => f.id === file.id);
    if (existingIndex !== -1) {
      merged[existingIndex] = {
        ...merged[existingIndex],
        ...file,
      };
    } else {
      merged.push(file);
    }
  });

  return groupDownloadedFiles(merged);
};

/** The downloaded part of one film, if anything of it is on disk and playable. */
export const findDownloadedFilm = (films: DownloadFilmInterface[], filmId: string): DownloadFilmInterface | null => (
  films.find(({ film }) => film.id === filmId) ?? null
);
