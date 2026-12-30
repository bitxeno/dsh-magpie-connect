import type { MagpieSettingsView } from '../settings.ts';
import type { SnapshotStatus } from './load-retry.ts';
import type { ModelRow } from './model-visibility.ts';
export declare const SETTINGS_API = "/api/magpie-settings";
export declare const MODELS_API = "/api/magpie-models";
export declare const PAGE_CACHE_TTL_MS = 30000;
export interface ModelsReply {
    models?: ModelRow[];
    revision?: string;
    account?: string;
    snapshot?: SnapshotStatus;
}
type Read = (path: string, revision: string) => Promise<unknown>;
/** The page revalidates on every mount, including within the TTL. This also
 * covers another tab switching keys at the same URL or a host hot reload. */
export declare function createSettingsCache(now?: () => number): {
    load: (read: Read) => Promise<{
        settings: MagpieSettingsView & ModelsReply;
        models: ModelRow[];
        snapshot: SnapshotStatus;
    }>;
    refresh: (read: Read) => Promise<ModelsReply>;
    clear: () => void;
};
export declare const settingsCache: {
    load: (read: Read) => Promise<{
        settings: MagpieSettingsView & ModelsReply;
        models: ModelRow[];
        snapshot: SnapshotStatus;
    }>;
    refresh: (read: Read) => Promise<ModelsReply>;
    clear: () => void;
};
export {};
