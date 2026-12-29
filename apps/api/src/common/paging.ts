import { BadRequestException } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { type FilterQuery, isValidObjectId, type Model, Types } from 'mongoose';

/** Rows on one page of the team's lists. */
export const PAGE = 25;
const DAY_MS = 24 * 60 * 60 * 1000;

export type Page<T> = {
  items: T[];
  /** Asks for the page after this one; missing on the last. */
  next?: string;
  /** How many there are on all pages, when it was asked for. */
  total?: number;
};
export type PageQuery = { text?: string; before?: string; total?: boolean };

export const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** What every list takes. A search is a name or an email, so it comes in the body: addresses are logged. */
export class PageDto implements PageQuery {
  @IsOptional() @Transform(trimmed) @IsString() @MinLength(1) @MaxLength(100) text?: string;
  /** The `next` of the page before. */
  @IsOptional() @IsString() @MaxLength(80) before?: string;
  /** Counting costs as much as a page, so it is only done when a list is opened, not on each page. */
  @IsOptional() @IsBoolean() total?: boolean;
}

export const SPANS = [1, 7, 30] as const;
export type Span = (typeof SPANS)[number];
export class SinceDto extends PageDto {
  /** Of the last so many days only. */
  @IsOptional() @IsIn(SPANS) days?: Span;
}
export const daysAgo = (days: number, now = Date.now()) => new Date(now - days * DAY_MS);

/** An id of the database begins with the second it was made in, so this needs no index of its own. */
export const createdSince = (date: Date) => ({
  _id: { $gte: Types.ObjectId.createFromTime(Math.floor(+date / 1000)) },
});

/** Anything else would quietly show the first page again. */
export function cursorId(id: string): string {
  if (!isValidObjectId(id)) throw new BadRequestException('There is no such page');
  return id;
}

/** The rows after the page that ended with `before`, in a list with the newest first. */
export const olderThan = <T>(wanted: FilterQuery<T>, before?: string): FilterQuery<T> =>
  before ? { $and: [wanted, { _id: { $lt: cursorId(before) } }] } : wanted;

/** Without a filter the database knows the number and does not have to go through all of them. */
export const countOf = <T>(model: Model<T>, wanted: FilterQuery<T>): Promise<number> =>
  Object.keys(wanted).length > 0
    ? model.countDocuments(wanted).exec()
    : model.estimatedDocumentCount().exec();

/** `rows` has one more than a page when there is a next one. */
export function toPage<T>(rows: T[], cursorOf: (row: T) => string, total?: number): Page<T> {
  const items = rows.slice(0, PAGE);
  return {
    items,
    ...(rows.length > PAGE ? { next: cursorOf(items[PAGE - 1]!) } : {}),
    ...(total === undefined ? {} : { total }),
  };
}

export async function mapPage<T, R>(page: Page<T>, map: (rows: T[]) => R[] | Promise<R[]>) {
  return { ...page, items: await map(page.items) } as Page<R>;
}

/** For a file: page after page, up to a thousand rows. `next` goes on after them. */
export async function gather<T>(load: (before?: string) => Promise<Page<T>>, before?: string) {
  const items: T[] = [];
  let next = before;
  for (let page = 0; page < 1000 / PAGE; page++) {
    const loaded = await load(next);
    items.push(...loaded.items);
    next = loaded.next;
    if (!next) break;
  }
  return { items, ...(next ? { next } : {}) } as Page<T>;
}

/** The letters as they are, big or small, anywhere in a text: signs of a pattern mean nothing. */
export const containing = (text: string) => ({
  $regex: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  $options: 'i',
});
/** The same for a list in memory. */
export const has = (text: string | undefined, ...fields: Array<string | undefined>) =>
  !text || fields.some((field) => field?.toLowerCase().includes(text.toLowerCase()));

/** A page out of a list in memory that is in order already. */
export function pageInMemory<T>(
  rows: T[],
  { before, total }: PageQuery,
  idOf: (row: T) => string,
): Page<T> {
  const from = before ? rows.findIndex((row) => idOf(row) === before) + 1 : 0;
  return toPage(rows.slice(from, from + PAGE + 1), idOf, total ? rows.length : undefined);
}
