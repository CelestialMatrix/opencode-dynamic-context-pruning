import type { CompressionBlock, SessionState } from "../state";
import { type IdFormat } from "../message-ids";
import type { BoundaryReference, CompressRangeToolArgs, InjectedSummaryResult, ParsedBlockPlaceholder, ResolvedRangeCompression, SearchContext } from "./types";
export declare function validateArgs(args: CompressRangeToolArgs): void;
/**
 * Resolves and validates the explicit replace request of one range entry.
 *
 * A block may only be replaced when it is an active compressed block that is
 * part of this range (its anchor lies inside the range, which includes start
 * and end boundary blocks). Anything else is rejected so that a mistyped ID
 * can never silently drop content.
 */
export declare function resolveReplaceBlockIds(rawIds: string[] | undefined, requiredBlockIds: number[], state: SessionState, prefix: string): number[];
/**
 * A block cannot be both kept (via its placeholder) and replaced in the same
 * summary. Reject the ambiguity instead of guessing.
 */
export declare function validateReplacePlaceholderConflicts(placeholders: ParsedBlockPlaceholder[], replacedBlockIds: number[], format: IdFormat, prefix: string): void;
/**
 * Messages covered only by replaced blocks. Their protected content (protected
 * user messages, <protect> tags, protected tools) was carried inside the old
 * summaries, so it must be re-extracted from the raw messages when the old
 * text is replaced. Messages that are still covered by another active block
 * keep their protected content in that block and are not re-opened.
 */
export declare function collectReopenedMessageIds(replacedBlockIds: number[], state: SessionState, searchContext: SearchContext): string[];
export declare function resolveRanges(args: CompressRangeToolArgs, searchContext: SearchContext, state: SessionState): ResolvedRangeCompression[];
export declare function validateNonOverlapping(plans: ResolvedRangeCompression[]): void;
export declare function parseBlockPlaceholders(summary: string, format?: IdFormat): ParsedBlockPlaceholder[];
export declare function validateSummaryPlaceholders(placeholders: ParsedBlockPlaceholder[], requiredBlockIds: number[], startReference: BoundaryReference, endReference: BoundaryReference, summaryByBlockId: Map<number, CompressionBlock>): number[];
export declare function injectBlockPlaceholders(summary: string, placeholders: ParsedBlockPlaceholder[], summaryByBlockId: Map<number, CompressionBlock>, startReference: BoundaryReference, endReference: BoundaryReference, replacedBlockIds?: number[]): InjectedSummaryResult;
export declare function appendMissingBlockSummaries(summary: string, missingBlockIds: number[], summaryByBlockId: Map<number, CompressionBlock>, consumedBlockIds: number[], format?: IdFormat): InjectedSummaryResult;
//# sourceMappingURL=range-utils.d.ts.map