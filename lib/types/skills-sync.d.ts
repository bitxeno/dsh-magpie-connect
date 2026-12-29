/**
 * Magpie Library skill sync for DSH.
 *
 * Magpie serves its Library's skills as a `.tar.gz` (`/v1/magpie/skills.tar.gz`)
 * and documents a POSIX `pull.sh` that writes them into agents' skill folders.
 * This module performs the same pull in pure Node so the settings page can run
 * it without a shell, and without breaking Windows:
 *
 * - only a folder carrying `.magpie-pulled` from the *same* gateway and still
 *   summing to its recorded `sum` is replaced or removed;
 * - a folder the user installed, a symlink, a folder from another gateway, and
 *   a pulled folder edited locally are kept and reported;
 * - the whole archive is downloaded and validated before any disk write, and
 *   each replacement is staged beside the target and swapped in atomically.
 *
 * The `sum` must stay byte-for-byte compatible with `pull.sh`, so a skill
 * pulled by the script is recognised here (and vice versa). `pull.sh` computes
 * it as:
 *
 *   (cd "$1" && find . -type f ! -name .magpie-pulled -exec cksum {} + | LC_ALL=C sort | cksum)
 *
 * That is: POSIX `cksum` for every regular file, lines sorted bytewise, then
 * POSIX `cksum` over the concatenated lines. {@link sumSkillDirectory}
 * implements exactly that without spawning `cksum`, `find`, `sort` or a shell.
 */
import { type SkillsDirMode } from './settings.ts';
/** Where Magpie gives the Library's skills as one `.tar.gz`. */
export declare const SKILLS_ARCHIVE_PATH = "/v1/magpie/skills.tar.gz";
/** Marker written beside each pulled skill's files. */
export declare const SKILLS_PULLED_MARK = ".magpie-pulled";
/** Archive member naming every skill the Library offers (including too-big ones). */
export declare const SKILLS_LIST_FILE = ".magpie-skills";
/** How long one archive download may take before giving up. */
export declare const SKILLS_SYNC_TIMEOUT_MS = 55000;
export type SkillsKeptReason = 'link' | 'yours' | 'other-source' | 'modified' | 'removed-modified';
/** One skill that was left untouched, with the reason the user should see. */
export interface SkillsKeptEntry {
    /** Skill folder name. */
    name: string;
    /** Target directory holding the kept folder. */
    dir: string;
    reason: SkillsKeptReason;
    /** Source base recorded on the marker, for `other-source`. */
    from?: string;
}
/** Result of one sync, shaped after pull.sh's own output. */
export interface SkillsSyncResult {
    /** Gateway base recorded in markers (`from=`). */
    base: string;
    /** Directories the sync looked at. */
    dirs: string[];
    /** Absolute paths newly pulled or updated. */
    pulled: string[];
    /** Absolute paths removed because the Library no longer lists them. */
    removed: string[];
    /** Folders kept as they were (user-owned, local edits, links, another gateway). */
    kept: SkillsKeptEntry[];
    /** Skills the gateway listed but left out of the archive for size. */
    tooBig: string[];
    /** Number of skills the gateway's Library lists. */
    total: number;
}
export interface SyncMagpieSkillsOptions {
    /** Effective gateway API root (e.g. `http://api.lan/v1`). */
    baseUrl: string;
    /** Gateway key used for the archive request. */
    apiKey: string;
    /** Override target folders; defaults to {@link resolveSkillDirs}. */
    dirs?: readonly string[];
    /** Directory mode used when `dirs` is omitted (`'dsh'` default). */
    dirMode?: SkillsDirMode;
    /** Environment used for default directories (tests inject this). */
    env?: NodeJS.ProcessEnv;
    /** Fetch implementation (tests inject a stub or real server). */
    fetchImpl?: typeof fetch;
    /** Archive download timeout in milliseconds. */
    timeoutMs?: number;
}
/** Options for {@link applySkillsArchive}. */
export interface ApplySkillsArchiveOptions {
    base: string;
    dirs: readonly string[];
    list: readonly string[];
    skills: ReadonlyMap<string, ParsedSkill>;
    tooBig?: readonly string[];
}
/** One regular file extracted from the archive. */
export interface ParsedSkillFile {
    data: Buffer;
    mode: number;
}
/** One skill folder extracted from the archive. */
export interface ParsedSkill {
    files: Map<string, ParsedSkillFile>;
}
/** One parsed archive: the Library's skill list and the skill folders sent. */
export interface ParsedSkillsArchive {
    list: string[];
    skills: Map<string, ParsedSkill>;
}
/**
 * POSIX `cksum` of a byte sequence.
 *
 * The CRC uses the POSIX polynomial and initial value, then the length is
 * folded in least-significant byte first (as the standard specifies) and the
 * result is complemented. This is *not* zlib's CRC-32, which is why the table
 * is local rather than `zlib.crc32`.
 */
export declare function posixCksum(bytes: Uint8Array): {
    crc: number;
    length: number;
};
/** One `cksum` output line (without filename) for a byte sequence. */
export declare function cksumLine(bytes: Uint8Array): string;
/**
 * Compute pull.sh's `sum` for a skill folder: POSIX cksum of every regular
 * file (`.magpie-pulled` excluded), lines sorted bytewise, cksum of the lines.
 *
 * Symlinks are skipped, matching `find -type f` without `-L`.
 */
export declare function sumSkillDirectory(dir: string): Promise<string>;
/** Inputs that select where synced skills are written. */
export interface SkillDirSelection {
    /** Symbolic directory mode; omitted reads as `'dsh'`. */
    mode?: SkillsDirMode;
    /** Environment used to resolve homes and `MAGPIE_SKILLS_DIRS`. */
    env?: NodeJS.ProcessEnv;
}
/** Whether `MAGPIE_SKILLS_DIRS` currently overrides the saved directory mode. */
export declare function skillDirSource(env?: NodeJS.ProcessEnv): 'env' | 'setting';
/**
 * Resolve the folders one sync writes into.
 *
 * `MAGPIE_SKILLS_DIRS` wins when set, exactly as in pull.sh (folders joined by
 * the platform path delimiter: `:` on macOS/Linux, `;` on Windows). Otherwise
 * the selected mode decides:
 *
 * - `dsh` (default): `$DSH_HOME/skills` (`~/.dsh/skills` by default) — only DSH
 *   reads it.
 * - `agents`: the shared global skill folder, `<agentsHome>/skills` where
 *   agentsHome is `$DSH_AGENTS_HOME` or `~/.agents`. `os.homedir()` resolves to
 *   the platform's home (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`),
 *   so the same mode works on macOS, Linux and Windows.
 */
export declare function resolveSkillDirs(selection?: SkillDirSelection): string[];
/**
 * Parse Magpie's skills `.tar.gz` into memory.
 *
 * Only regular files and directories are materialised; links and other entry
 * types are ignored rather than created. Every path is validated so an entry
 * cannot escape its skill folder, and a missing `.magpie-skills` list rejects
 * the archive (pull.sh refuses it too: without the list a partial archive
 * would look like skills removed from the Library).
 */
export declare function parseSkillsArchive(archive: Uint8Array): ParsedSkillsArchive;
/** Parse the `from=` and `sum=` lines pull.sh writes to `.magpie-pulled`. */
export declare function parsePulledMarker(text: string): {
    from?: string;
    sum?: string;
};
/**
 * Apply a parsed archive to the target folders using pull.sh's rules.
 *
 * Exported separately from the network path so tests can drive every
 * keep/replace/remove branch without a server.
 */
export declare function applySkillsArchive(options: ApplySkillsArchiveOptions): Promise<SkillsSyncResult>;
/**
 * Download and apply Magpie's skills archive.
 *
 * The archive is fully downloaded, decompressed and validated before the first
 * filesystem mutation, so a network error, an HTTP error or a malformed archive
 * leaves every existing skill untouched.
 */
export declare function syncMagpieSkills(options: SyncMagpieSkillsOptions): Promise<SkillsSyncResult>;
