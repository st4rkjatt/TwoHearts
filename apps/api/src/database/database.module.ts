import { DynamicModule, Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { DatabaseStatus as ConnectionStatus } from '@twohearts/contracts';

export interface DatabaseStatus {
  configured: boolean;
  status: ConnectionStatus;
}

type MutableDatabaseStatus = DatabaseStatus;

const DATABASE_STATUS = Symbol('DATABASE_STATUS');

@Injectable()
export class DatabaseStatusService {
  constructor(@Inject(DATABASE_STATUS) private readonly databaseStatus: MutableDatabaseStatus) {}

  getStatus(): DatabaseStatus {
    return { ...this.databaseStatus };
  }
}

@Global()
@Module({})
export class DatabaseModule {
  static register(): DynamicModule {
    const mongoUri = process.env.MONGO_URI;
    const databaseStatus: MutableDatabaseStatus = {
      configured: Boolean(mongoUri),
      status: mongoUri ? 'connecting' : 'disabled',
    };
    const logger = new Logger('Database');
    const setStatus = (status: ConnectionStatus, errorType?: string): void => {
      if (databaseStatus.status === status) return;
      databaseStatus.status = status;
      const entry = JSON.stringify({
        event: `database.${status}`,
        ...(errorType ? { errorType } : {}),
      });
      if (status === 'error') logger.error(entry);
      else logger.log(entry);
    };
    const imports = mongoUri
      ? [
          MongooseModule.forRootAsync({
            connectionName: 'DATABASE_CONNECTION',
            useFactory: () => ({
              uri: mongoUri,
              serverSelectionTimeoutMS: 5000,
              onConnectionCreate: (connection) => {
                connection.on('connected', () => setStatus('connected'));
                connection.on('disconnected', () => setStatus('disconnected'));
                connection.on('error', (error: unknown) =>
                  setStatus('error', error instanceof Error ? error.name : 'UnknownError'),
                );
              },
            }),
          }),
        ]
      : [];

    return {
      module: DatabaseModule,
      imports,
      providers: [DatabaseStatusService, { provide: DATABASE_STATUS, useValue: databaseStatus }],
      exports: [DatabaseStatusService],
    };
  }
}
