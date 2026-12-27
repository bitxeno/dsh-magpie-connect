import { type SnapshotStatus } from './load-retry.ts';
import type { ModelsReply } from './settings-cache.ts';
/** Shared by successive mounts on one connection. All saves, including the
 * connection form, go through the same barrier. Reset revokes queued work. */
export declare function createSettingsWrites(): {
    run: <T>(task: (signal: AbortSignal) => Promise<T>) => Promise<T>;
    idle: () => Promise<void>;
    signal: AbortSignal;
    cancel: () => void;
};
/** A single cancellable poll sequence serves both initial load and a saved
 * connection. Every callback checks ownership again after asynchronous work. */
export declare function createModelPoller(read: () => Promise<ModelsReply>, paint: (value: ModelsReply) => void, status: (state: 'pending' | 'ready' | 'failed') => void, delay?: number): {
    cancel: () => void;
    watch(snapshot: SnapshotStatus): void;
    reload(): Promise<void>;
};
