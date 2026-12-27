import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Ip,
  Module,
  Post,
  UseGuards,
} from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { Model } from 'mongoose';
import { createHash } from 'node:crypto';

import { AdminGuard } from '../admin/admin.guard';
import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { redact } from './redact';

const KEPT_SECONDS = 30 * 24 * 60 * 60;
const PER_HOUR = 20;
const CRASHES = Symbol('CRASHES');

export class CrashDto {
  @IsIn(['js', 'native', 'unity']) source!: 'js' | 'native' | 'unity';
  @IsString() @Matches(/^[\w.+-]{1,40}$/) appVersion!: string;
  @IsOptional() @IsString() @Matches(/^[\w .-]{1,40}$/) system?: string;
  @IsString() @MaxLength(200) name!: string;
  @IsString() @MaxLength(1000) message!: string;
  @IsString() @MaxLength(12_000) stack!: string;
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
export type StoredCrash = Omit<CrashReport, never>;
type NewCrash = Omit<StoredCrash, 'count' | 'firstAt' | 'lastAt'>;

export interface CrashStore {
  add(crash: NewCrash, now: Date): Promise<void>;
  list(): Promise<StoredCrash[]>;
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
  async list() {
    return [...this.crashes.values()].sort((a, b) => b.count - a.count);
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
  async list() {
    return this.model.find().select('-_id -__v').sort({ count: -1 }).limit(200).lean().exec();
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

  list() {
    return this.store.list();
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

  @Get('admin/crashes')
  @UseGuards(AdminGuard)
  @Header('Cache-Control', 'no-store')
  async list() {
    return { success: true, data: { crashes: await this.crashes.list() } };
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
    AdminGuard,
    AuthRateLimiter,
  ],
})
export class DiagnosticsModule {}
