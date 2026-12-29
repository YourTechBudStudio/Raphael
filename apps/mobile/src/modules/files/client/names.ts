/**
 * Pure name-clash detection and next-free numbered filename generation.
 *
 * `modules/files/` never imports `unsent` or any screen capability, so clash checking takes the
 * known names under the parent as input and compares derived slugs from `@raphael/contracts`.
 */

import { deriveSlug, inspectFileName, normalizeFileName } from '@raphael/contracts/nodes';
import { Either } from 'effect';

import { splitStemAndExtension } from '../../../infrastructure/files/mime.ts';

export type NameTakenChoice = 'both' | 'replace' | 'skip';

export type NameHolder =
  | { readonly kind: 'file'; readonly id: number; readonly archived: boolean }
  | { readonly kind: 'note' };

export interface NameClash {
  readonly fileName: string;
  /** What holds the name. Replace is offered only for a file. */
  readonly holder: NameHolder;
}

export interface KnownName {
  readonly slug: string;
  readonly holder: NameHolder;
}

export interface DetectedClash {
  readonly index: number;
  readonly clash: NameClash;
}

export interface ClashCheckResult {
  readonly clashes: readonly DetectedClash[];
  /**
   * Names after resolving in-batch duplicates (when nothing under the parent holds the name).
   * Clashing entries keep their original name until the user chooses Keep both / Replace / Skip.
   */
  readonly resolvedNames: readonly string[];
}

const slugOf = (fileName: string): string | null => {
  const derived = deriveSlug(normalizeFileName(fileName));
  return Either.isRight(derived) ? derived.right : null;
};

/**
 * Fits `${stem}-${suffix}${extension}` within `inspectFileName` bounds by trimming whole code
 * points off the stem when the original name is near the slug/title length limit.
 */
const fitSuffixedCandidate = (stem: string, suffix: number, extension: string): string | null => {
  const tail = `-${suffix}${extension}`;
  const stemPoints = [...stem];
  for (let len = stemPoints.length; len >= 1; len -= 1) {
    const candidate = `${stemPoints.slice(0, len).join('').trimEnd()}${tail}`;
    if (inspectFileName(candidate) === undefined) {
      return candidate;
    }
  }
  const fallback = `file${tail}`;
  return inspectFileName(fallback) === undefined ? fallback : null;
};

/**
 * Returns the next free numbered filename (`report-2.pdf`, `report-3.pdf`, …) whose derived slug
 * is not in `takenSlugs` and whose name passes `inspectFileName`.
 */
export const nextFreeName = (fileName: string, takenSlugs: ReadonlySet<string>): string => {
  const normalized = normalizeFileName(fileName);
  const currentSlug = slugOf(normalized);
  if (
    inspectFileName(normalized) === undefined &&
    currentSlug !== null &&
    !takenSlugs.has(currentSlug)
  ) {
    return normalized;
  }

  const { stem, extension } = splitStemAndExtension(normalized);
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = fitSuffixedCandidate(stem, suffix, extension);
    if (candidate === null) continue;
    const slug = slugOf(candidate);
    if (slug !== null && !takenSlugs.has(slug)) {
      return candidate;
    }
  }

  let suffix = 10_000;
  for (;;) {
    const candidate = fitSuffixedCandidate('file', suffix, extension);
    if (candidate !== null) {
      const slug = slugOf(candidate);
      if (slug !== null && !takenSlugs.has(slug)) return candidate;
    }
    suffix += 1;
  }
};

/**
 * Checks a batch of picked filenames against `knownNames` under the same parent.
 *
 * - Compares derived slugs from `@raphael/contracts`, not raw file names.
 * - If a name clashes with an existing known item, records a `NameClash` with its holder.
 * - If the same free name appears twice in one batch (and nothing under the parent holds it),
 *   the later file automatically takes `nextFreeName` without prompting.
 */
export const detectNameClashes = (
  fileNames: readonly string[],
  knownNames: readonly KnownName[],
): ClashCheckResult => {
  const knownBySlug = new Map<string, NameHolder>();
  const reservedSlugs = new Set<string>();

  for (const item of knownNames) {
    knownBySlug.set(item.slug, item.holder);
    reservedSlugs.add(item.slug);
  }

  const clashes: DetectedClash[] = [];
  const resolvedNames: string[] = [];

  fileNames.forEach((rawName, index) => {
    const normalized = normalizeFileName(rawName);
    const slug = slugOf(normalized);

    if (slug === null) {
      resolvedNames.push(normalized);
      return;
    }

    const holder = knownBySlug.get(slug);
    if (holder !== undefined) {
      clashes.push({ index, clash: { fileName: normalized, holder } });
      resolvedNames.push(normalized);
      return;
    }

    if (reservedSlugs.has(slug)) {
      const next = nextFreeName(normalized, reservedSlugs);
      const nextSlug = slugOf(next);
      if (nextSlug !== null) reservedSlugs.add(nextSlug);
      resolvedNames.push(next);
      return;
    }

    reservedSlugs.add(slug);
    resolvedNames.push(normalized);
  });

  return { clashes, resolvedNames };
};
