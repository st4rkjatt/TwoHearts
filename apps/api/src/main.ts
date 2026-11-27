import 'reflect-metadata';
import './config/load-runtime-environment';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { loadEnvironment } from '@twohearts/config';

import { AppModule } from './app.module';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { DatabaseStatusService } from './database/database.module';
import { sanitizeLogContext } from './observability/safe-log';

async function bootstrap(): Promise<void> {
  const environment = loadEnvironment(process.env);
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = new Logger('TwoHeartsApi');

  app.enableShutdownHooks();
  app.enableCors({
    origin: environment.allowedOrigins.includes('*') ? true : environment.allowedOrigins,
  });
  app.useGlobalFilters(new ApiExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
  );
  app.use((request: Request, response: Response, next: NextFunction) => {
    const startedAt = Date.now();
    response.on('finish', () => {
      logger.log(
        JSON.stringify(
          sanitizeLogContext({
            event: 'http.request',
            method: request.method,
            path: request.path,
            statusCode: response.statusCode,
            durationMs: Date.now() - startedAt,
          }),
        ),
      );
    });
    next();
  });
  app.useLogger(logger);
  await app.listen(environment.port);
  const database = app.get(DatabaseStatusService).getStatus();
  logger.log(
    JSON.stringify(
      sanitizeLogContext({
        event: 'api.started',
        port: environment.port,
        database,
      }),
    ),
  );
}

void bootstrap();
