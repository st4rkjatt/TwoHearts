import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Ip,
  Module,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { Model, type QueryFilter } from 'mongoose';
import { createHash } from 'node:crypto';

import { AdminOnly } from '../admin/admin.guard';
import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import {
  containing,
  countOf,
  has,
  PAGE,
  type Page,
  PageDto,
  pageInMemory,
  type PageQuery,
  toPage,
} from '../common/paging';
import { redact } from './redact';

const KEPT_SECONDS = 30 * 24 * 60 * 60;
const PER_HOUR = 20;
const CRASHES = Symbol('CRASHES');

const SOURCES = ['js', 'native', 'unity'] as const;
type Source = (typeof SOURCES)[number];
const VERSION = /^[\w.+-]{1,40}$/;

export class CrashDto {
  @IsIn(SOURCES) source!: Source;
  @IsString() @Matches(VERSION) appVersion!: string;
  @IsOptional() @IsString() @Matches(/^[\w .-]{1,40}$/) system?: string;
  @IsString() @MaxLength(200) name!: string;
  @IsString() @MaxLength(1000) message!: string;
  @IsString() @MaxLength(12_000) stack!: string;
}

/** The text is a part of what fell over, its message or its place in the program. */
export class CrashQueryDto extends PageDto {
  @IsOptional() @IsIn(SOURCES) source?: Source;
  @IsOptional() @IsString() @Matches(VERSION) appVersion?: string;
  /** Otherwise the ones that came most often come first. */
  @IsOptional() @IsIn(['count', 'lastAt']) order?: 'count' | 'lastAt';
}
export class FingerprintDto {
  @Matches(/^[\da-f]{64}$/) fingerprint!: string;
}

/**
 * The same crash once, with how often it came. It holds no account, address or phone, and goes by
 * itself 30 days after it was last seen.
 */
@Schema({ collection: 'crash_reports' })
export class CrashReport {
  @Prop({ required: true, unique: true }) fingerprint!: string;
  @Prop({ required: true }) source!: string;
  @Prop({ required: true }) appVersion!: string;
  @Prop({ type: String }) system?: string;
  @Prop({ required: true }) name!: string;
  @Prop({ type: String, default: '' }) message!: string;
  @Prop({ type: String, default: '' }) stack!: string;
  @Prop({ required: true, default: 0 }) count!: number;
  @Prop({ type: Date, required: true }) firstAt!: Date;
  @Prop({ type: Date, required: true, expires: KEPT_SECONDS }) lastAt!: Date;
}
export const CrashReportSchema = SchemaFactory.createForClass(CrashReport);
CrashReportSchema.index({ count: -1, fingerprint: 1 });
export type StoredCrash = Omit<CrashReport, never>;
type NewCrash = Omit<StoredCrash, 'count' | 'firstAt' | 'lastAt'>;
/** The place in the program is long, and only shown with one crash. */
export type ListedCrash = Omit<StoredCrash, 'stack' | 'message' | 'firstAt' | 'system'>;
export type CrashSearch = PageQuery & Pick<CrashQueryDto, 'source' | 'appVersion' | 'order'>;

export interface CrashStore {
  add(crash: NewCrash, now: Date): Promise<void>;
  search(query: CrashSearch): Promise<Page<ListedCrash>>;
  find(fingerprint: string): Promise<StoredCrash | undefined>;
  /** The app versions that fell over. */
  versions(): Promise<string[]>;
  countSince(date: Date): Promise<number>;
}

@Injectable()
export class InMemoryCrashStore implements CrashStore {
  private readonly crashes = new Map<string, StoredCrash>();
  async add(crash: NewCrash, now: Date) {
    const known = this.crashes.get(crash.fingerprint);
    this.crashes.set(crash.fingerprint, {
      ...crash,
      count: (known?.count ?? 0) + 1,
      firstAt: known?.firstAt ?? now,
      lastAt: now,
    });
  }
  async search({ text, source, appVersion, order = 'count', ...page }: CrashSearch) {
    const found = [...this.crashes.values()]
      .filter(
        (crash) =>
          has(text, crash.name, crash.message, crash.stack) &&
          (!source || crash.source === source) &&
          (!appVersion || crash.appVersion === appVersion),
      )
      .sort((a, b) => +b[order] - +a[order])
      .map(({ fingerprint, source, appVersion, name, count, lastAt }) => ({
        ...{ fingerprint, source, appVersion, name, count, lastAt },
      }));
    return pageInMemory<ListedCrash>(found, page, ({ fingerprint }) => fingerprint);
  }
  async find(fingerprint: string) {
    return this.crashes.get(fingerprint);
  }
  async versions() {
    return [...new Set([...this.crashes.values()].map(({ appVersion }) => appVersion))];
  }
  async countSince(date: Date) {
    return [...this.crashes.values()].filter(({ lastAt }) => lastAt >= date).length;
  }
}

@Injectable()
export class MongoCrashStore implements CrashStore {
  constructor(
    @InjectModel(CrashReport.name, 'DATABASE_CONNECTION')
    private readonly model: Model<CrashReport>,
  ) {}
  async add({ fingerprint, ...crash }: NewCrash, now: Date) {
    await this.model
      .updateOne(
        { fingerprint },
        { $set: { ...crash, lastAt: now }, $setOnInsert: { firstAt: now }, $inc: { count: 1 } },
        { upsert: true },
      )
      .exec();
  }
  async search({ text, source, appVersion, order = 'count', before, total }: CrashSearch) {
    const wanted: QueryFilter<CrashReport> = {
      ...(source ? { source } : {}),
      ...(appVersion ? { appVersion } : {}),
      ...(text
        ? { $or: ['name', 'message', 'stack'].map((f) => ({ [f]: containing(text) })) }
        : {}),
    };
    // Where the page before ended. The number alone could be the same for many.
    const [, value, fingerprint] = /^(\d+)-(\w+)$/.exec(before ?? '') ?? [];
    if (before && !fingerprint) throw new BadRequestException('There is no such page');
    const last = order === 'count' ? Number(value) : new Date(Number(value));
    const after = fingerprint && {
      [order]: { $lte: last },
      $or: [{ [order]: { $lt: last } }, { fingerprint: { $gt: fingerprint } }],
    };
    const [values, count] = await Promise.all([
      this.model
        .find(after ? { $and: [wanted, after] } : wanted)
        .select('-_id fingerprint source appVersion name count lastAt')
        .sort({ [order]: -1, fingerprint: 1 })
        .limit(PAGE + 1)
        .lean<ListedCrash[]>()
        .exec(),
      total ? countOf(this.model, wanted) : undefined,
    ]);
    return toPage(values, (row) => `${+row[order]}-${row.fingerprint}`, count);
  }
  async find(fingerprint: string) {
    const value = await this.model.findOne({ fingerprint }).select('-_id -__v').lean().exec();
    return value ?? undefined;
  }
  versions() {
    return this.model.distinct('appVersion').exec();
  }
  countSince(date: Date) {
    return this.model.countDocuments({ lastAt: { $gte: date } }).exec();
  }
}

/** Off unless CRASH_REPORTS is "on": the privacy policy has to say so first. */
const isOn = () => process.env.CRASH_REPORTS === 'on';

@Injectable()
export class CrashReportsService {
  constructor(
    @Inject(CRASHES) private readonly store: CrashStore,
    private readonly limiter: AuthRateLimiter,
  ) {}

  async add(input: CrashDto, ip?: string): Promise<{ kept: boolean }> {
    if (!isOn()) return { kept: false };
    this.limiter.check(`crash:${ip ?? ''}`, PER_HOUR, 60 * 60 * 1000);
    const name = redact(input.name, 120);
    const stack = redact(input.stack, 8000);
    const top = stack.split('\n').slice(0, 6).join('\n').replace(/:\d+/g, '');
    await this.store.add(
      {
        fingerprint: createHash('sha256')
          .update(`${input.source}\n${input.appVersion}\n${name}\n${top}`)
          .digest('hex'),
        source: input.source,
        appVersion: input.appVersion,
        ...(input.system ? { system: input.system } : {}),
        name,
        message: redact(input.message, 300),
        stack,
      },
      new Date(),
    );
    return { kept: true };
  }

  async list(query: CrashSearch) {
    const [page, versions] = await Promise.all([this.store.search(query), this.store.versions()]);
    // The newest version first, in the order of its numbers: 1.10 comes after 1.9.
    const newestFirst = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true });
    return { ...page, on: isOn(), versions: versions.sort(newestFirst) };
  }

  async one(fingerprint: string): Promise<StoredCrash> {
    const crash = await this.store.find(fingerprint);
    if (!crash) throw new NotFoundException('This crash is gone: nobody had it for 30 days');
    return crash;
  }

  countSince(date: Date): Promise<number> {
    return this.store.countSince(date);
  }

  get isOn(): boolean {
    return isOn();
  }
}

/** Without signing in: an app may fall over before it gets that far. */
@Controller()
export class CrashReportsController {
  constructor(private readonly crashes: CrashReportsService) {}

  @Post('diagnostics/crashes')
  @HttpCode(200)
  async add(@Body() input: CrashDto, @Ip() ip?: string) {
    return { success: true, data: await this.crashes.add(input, ip) };
  }

  @Post('admin/crashes/search')
  @HttpCode(200)
  @AdminOnly('crashes')
  async list(@Body() query: CrashQueryDto) {
    return { success: true, data: await this.crashes.list(query) };
  }

  @Get('admin/crashes/:fingerprint')
  @AdminOnly('crashes')
  async one(@Param() { fingerprint }: FingerprintDto) {
    return { success: true, data: { crash: await this.crashes.one(fingerprint) } };
  }
}

const withMongo = Boolean(process.env.MONGO_URI);

@Module({
  imports: withMongo
    ? [
        MongooseModule.forFeature(
          [{ name: CrashReport.name, schema: CrashReportSchema }],
          'DATABASE_CONNECTION',
        ),
      ]
    : [],
  controllers: [CrashReportsController],
  providers: [
    { provide: CRASHES, useClass: withMongo ? MongoCrashStore : InMemoryCrashStore },
    CrashReportsService,
    AuthRateLimiter,
  ],
  exports: [CrashReportsService],
})
export class DiagnosticsModule {}
