import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { WinstonLoggerService } from './common/logger/winston-logger.service';
import type { EnvironmentVariables } from './config/env.validation';

async function bootstrap() {
  // `bodyParser: false`: los parsers los registra `configureApp` en un punto
  // conocido de la cadena (ver app.setup.ts).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false,
  });

  app.useLogger(app.get(WinstonLoggerService));

  const config = app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);
  configureApp(app, config);

  await app.listen(config.get('PORT', { infer: true }));
}
void bootstrap();
