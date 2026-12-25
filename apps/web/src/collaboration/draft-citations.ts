import { lookupDoi, remoteRequest, type CitationName, type CitationRecord } from '@recto/citations';
import { workspacePath } from '@recto/core';
import { doiUrl } from '@recto/rendering';

// A citation is display metadata. Never serialize a project's BibTeX,
// file paths, URLs, notes or other fields supplied by a bibliography.
export function citationMetadata(value: unknown) {
  if (!value || typeof value !== 'object' || !('key' in value)) return;
  const { key } = value;
  if (typeof key !== 'string' || !key || key.length > 512) return;
  const request = remoteRequest(key);
  const doi =
    'doi' in value && typeof value.doi === 'string' && value.doi.length <= 512 && doiUrl(value.doi)
      ? value.doi
      : request && lookupDoi(request);
  if (!doi) return;
  const field = (text: unknown, length: number) => (typeof text === 'string' ? text.slice(0, length) : '');
  // Inline labels need at most two names and a third to signal “et al.”
  const authors: CitationName[] = [];
  if ('authors' in value && Array.isArray(value.authors)) {
    for (const name of value.authors.slice(0, 3) as unknown[]) {
      if (!name || typeof name !== 'object') continue;
      if ('literal' in name && typeof name.literal === 'string') authors.push({ literal: field(name.literal, 256) });
      else if ('family' in name && typeof name.family === 'string') authors.push({ family: field(name.family, 256) });
    }
  }
  const record = {
    authors,
    key,
    doi,
    title: field('title' in value && value.title, 1800),
    author: field('author' in value && value.author, 1800),
    year: field('year' in value && value.year, 40),
  };
  if (JSON.stringify(record).length > 7000) return;
  return record;
}

export type CitationMetadata = NonNullable<ReturnType<typeof citationMetadata>>;

export function guestCitation(record: CitationMetadata): CitationRecord {
  return { ...record, raw: '', source: workspacePath('shared-references'), type: 'misc' };
}
