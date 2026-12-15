import { NativeModule, requireNativeModule } from 'expo';

import { TvChannelInfo, TvChannelSpec, TvProgramSpec } from './ReactNativeTvChannels';

declare class ReactNativeTvChannelsModule extends NativeModule {
  isSupported(): boolean;
  getChannels(): Promise<TvChannelInfo[]>;
  syncChannels(channels: TvChannelSpec[]): Promise<TvChannelInfo[]>;
  deleteChannelsExcept(providerIds: string[]): Promise<number>;
  requestChannelBrowsable(channelId: number): Promise<boolean>;
  scheduleBackgroundSync(intervalMinutes: number): Promise<boolean>;
  cancelBackgroundSync(): Promise<boolean>;
  publishProgramDetails(intentUri: string, details: string, longDescription: string | null): Promise<void>;
  appendPrograms(providerId: string, programs: TvProgramSpec[]): Promise<number>;
  publishResult(key: string, value: string): void;
}

export default requireNativeModule<ReactNativeTvChannelsModule>('ReactNativeTvChannels');
