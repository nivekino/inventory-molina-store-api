import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { LoggerModule } from './common/logger/logger.module';
import { validateEnv, type EnvironmentVariables } from './config/env.validation';
import { HealthModule } from './health/health.module';

/**
 * Raiz de composicion de la aplicacion: configuracion, conexion a la base,
 * infraestructura transversal global y los modulos de cada feature. Ninguna
 * logica de negocio vive aqui.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    LoggerModule,
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        type: 'postgres' as const,
        host: config.get('DB_HOST', { infer: true }),
        port: config.get('DB_PORT', { infer: true }),
        username: config.get('DB_USER', { infer: true }),
        password: config.get('DB_PASS', { infer: true }),
        database: config.get('DB_NAME', { infer: true }),
        autoLoadEntities: true,
        /**
         * `synchronize` SIEMPRE apagado, incluso en desarrollo.
         *
         * El esquema lo definen las migraciones versionadas de `sql/`, no las
         * entidades. Con `synchronize` activo, TypeORM compararia sus entidades
         * contra la base y "corregiria" las diferencias al arrancar: renombraria
         * y **borraria** columnas que no reconoce. Sobre el inventario real de la
         * tienda, eso es perdida de datos en silencio.
         *
         * Un cambio de esquema es una migracion nueva (`sql/NNN-*.sql`) aplicada
         * con `bun run db:migrar`. Es un paso mas que `synchronize: true`, y es
         * el paso que evita que la aplicacion modifique su propia base al arrancar.
         */
        synchronize: false,
        // Reintentos: el contenedor de la API puede arrancar antes que PostgreSQL
        // aunque compose declare `depends_on` con healthcheck.
        retryAttempts: 5,
        retryDelay: 5000,
      }),
    }),
    HealthModule,
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule {}
