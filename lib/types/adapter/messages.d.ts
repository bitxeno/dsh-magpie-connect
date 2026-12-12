/**
 * Harness GenerateOptions -> pi-ai Context conversion, with image support.
 *
 * Text-only requests convert synchronously (`toPiContext`); requests carrying
 * durable image blocks resolve bytes through the harness attachment service
 * (`toPiContextWithImages`, async). pi-ai then encodes images as OpenAI
 * `image_url` (completions) or `input_image` (responses) parts.
 */
export interface ImageAttachmentRef {
    attachmentId: string;
    mediaType: string;
    bytes: number;
    width: number;
    height: number;
    name?: string;
}
export interface FileAttachmentRef {
    attachmentId: string;
    name: string;
    bytes: number;
}
export interface HarnessTool {
    name: string;
    description: string;
    parameters: unknown;
}
export type HarnessBlock = {
    type: 'text';
    text: string;
} | {
    type: 'reasoning';
    text: string;
} | {
    type: 'tool-call';
    id: string;
    name: string;
    arguments: string;
} | {
    type: 'image';
    attachment: ImageAttachmentRef;
    offloaded?: true;
    [key: string]: unknown;
} | {
    type: 'file';
    attachment: FileAttachmentRef;
    [key: string]: unknown;
} | {
    type: 'tool-result';
    toolCallId: string;
    content: HarnessBlock[];
    isError?: boolean;
    [key: string]: unknown;
} | {
    type: string;
    [key: string]: unknown;
};
export interface HarnessMessage {
    role: 'system' | 'user' | 'assistant' | 'tool' | 'developer';
    content: HarnessBlock[];
    source?: {
        kind: string;
        provider?: string;
        model?: string;
        callId?: string;
        [key: string]: unknown;
    };
    toolCallId?: string;
    isError?: boolean;
    [key: string]: unknown;
}
export interface HarnessGenerateOptions {
    provider: string;
    model: string;
    messages: HarnessMessage[];
    system?: string;
    tools?: HarnessTool[];
    maxTokens?: number;
    temperature?: number;
    reasoningEffort?: string;
    signal?: AbortSignal;
    /** Declared auxiliary request purpose (e.g. `compaction`); absent for ordinary turns. */
    purpose?: string;
    [key: string]: unknown;
}
/** pi-ai message vocabulary (subset we emit). */
export type PiMessage = {
    role: 'user';
    content: string | PiContentBlock[];
    timestamp: number;
} | {
    role: 'assistant';
    content: PiAssistantBlock[];
    api: 'openai-completions' | 'openai-responses';
    provider: string;
    model: string;
    usage: PiUsage;
    stopReason: 'stop' | 'toolUse';
    timestamp: number;
} | {
    role: 'toolResult';
    toolCallId: string;
    toolName: string;
    content: PiContentBlock[];
    isError: boolean;
    timestamp: number;
};
export type PiAssistantBlock = {
    type: 'text';
    text: string;
} | {
    type: 'thinking';
    thinking: string;
} | {
    type: 'toolCall';
    id: string;
    name: string;
    arguments: Record<string, unknown>;
};
export type PiContentBlock = {
    type: 'text';
    text: string;
} | {
    type: 'image';
    data: string;
    mimeType: string;
};
export interface PiUsage {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cost: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        total: number;
    };
}
export interface PiTool {
    name: string;
    description: string;
    parameters: unknown;
}
export interface PiContext {
    systemPrompt?: string;
    messages: PiMessage[];
    tools?: PiTool[];
}
/** Attachment service surface we consume (structural subset of dsh-attachment). */
export interface AttachmentStore {
    readImageRequest(ref: ImageAttachmentRef, target: {
        width: number;
        height: number;
        maxBytes: number;
        maxImageBytes: number;
        imageTargetBytes: number;
    }, signal?: AbortSignal): Promise<{
        data: Uint8Array;
        mediaType: string;
        bytes: number;
        width: number;
        height: number;
    }>;
}
export interface RequestImageVersion {
    data: Uint8Array;
    mediaType: string;
    bytes: number;
    width: number;
    height: number;
}
export declare function zeroUsage(): PiUsage;
/**
 * True when any message carries an image block, including one the surface has
 * already offloaded.
 *
 * Mirrors `@deepseek-ai/dsh-llm`'s `contentHasImage`: an offloaded occurrence
 * is still an image block, and every route must project it to placeholder text
 * rather than treat the history as image-free. Treating offloaded blocks as
 * "no image" is what made an all-offloaded history fall into the text path,
 * which cannot represent them.
 */
export declare function contentHasImage(messages: readonly HarnessMessage[]): boolean;
/**
 * True when any message carries a retained (non-offloaded) image block, i.e.
 * an occurrence whose bytes must be read from the attachment service.
 *
 * Offloaded occurrences need no bytes — they become placeholder text — so a
 * history containing only offloaded images can be served without that service.
 */
export declare function contentHasRetainedImage(messages: readonly HarnessMessage[]): boolean;
/**
 * Placeholder text for one offloaded image occurrence.
 *
 * Mirrors `offloadedImageText(ref)` from `@deepseek-ai/dsh-llm`'s `content.ts`
 * (called without a resolved access path, which is the only form available to
 * a route that has no attachment service). Kept local because this plugin
 * deliberately imports no `@deepseek-ai/*` package — see `src/homeDir.ts`.
 */
export declare function offloadedImageText(ref: ImageAttachmentRef): string;
/**
 * Replace every offloaded image occurrence in the request history with its
 * placeholder text, leaving retained occurrences untouched.
 *
 * Mirrors `projectOffloadedImages` from `@deepseek-ai/dsh-llm`'s `content.ts`:
 * an offloaded occurrence is a durable surface fact, so every route renders the
 * same placeholder instead of pretending the history carries no image. Kept
 * local for the same reason as {@link offloadedImageText}.
 *
 * @param messages - request history carrying the surface's `offloaded` marks.
 * @returns the original list when nothing is offloaded, otherwise shallow
 *   message copies with placeholder text in place of the omitted images.
 */
export declare function projectOffloadedImages(messages: readonly HarnessMessage[]): readonly HarnessMessage[];
/**
 * Request target for one attachment: fit within the pixel budget, cap bytes.
 *
 * DSH's attachment service splits the byte limit into a hard `maxImageBytes`
 * (encoded bytes, before base64) and a preferred `imageTargetBytes` (no
 * greater than the hard limit). Older DSH releases used a single `maxBytes`;
 * sending that shape now fails with INVALID_ATTACHMENT_REF because the hard
 * limit arrives as undefined.
 */
export declare function requestImageTarget(ref: ImageAttachmentRef): {
    width: number;
    height: number;
    /** Legacy hard limit used by DSH versions before 0.2.2-rc.5. */
    maxBytes: number;
    maxImageBytes: number;
    imageTargetBytes: number;
};
/**
 * Resolve every retained image to request bytes. Offloaded occurrences need
 * no bytes (placeholder text only) and are skipped here.
 */
export declare function prepareRequestImages(messages: readonly HarnessMessage[], attachments: AttachmentStore, signal?: AbortSignal): Promise<Map<string, RequestImageVersion>>;
/** User/tool-result content with images resolved to handle text + bytes. */
export declare function userContentWithImages(blocks: HarnessBlock[], requestImages: Map<string, RequestImageVersion>): string | PiContentBlock[];
/**
 * Text-only conversion (no image bytes needed).
 *
 * Offloaded image occurrences carry no bytes to resolve: they are a durable
 * surface fact and become placeholder text, exactly as they do on the
 * image-aware path. A retained image still needs the attachment service, so
 * callers must route a request carrying one through
 * `toPiContextWithImages` instead.
 */
export declare function toPiContext(options: HarnessGenerateOptions, entryEndpoints?: readonly string[]): PiContext;
/**
 * Image-aware conversion: retained images resolve to request bytes via the
 * attachment service; offloaded images become placeholder text.
 */
export declare function toPiContextWithImages(options: HarnessGenerateOptions, attachments: AttachmentStore, entryEndpoints?: readonly string[]): Promise<PiContext>;
