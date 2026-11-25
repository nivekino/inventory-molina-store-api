import { Module } from '@nestjs/common';
import { CheckHealthUseCase } from './application/check-health.use-case';
import { DATABASE_PROBE } from './application/ports/database-probe.port';
import { TypeormDatabaseProbe } from './infrastructure/typeorm-database-probe';
import { HealthController } from './presentation/health.controller';

/**
 * Raiz de composicion de la feature: el UNICO archivo que conoce las tres capas
 * y las enlaza. Aqui se decide que adaptador implementa cada puerto
 * (`useClass`), y en ningun otro lado.
 */
@Module({
  controllers: [HealthController],
  providers: [CheckHealthUseCase, { provide: DATABASE_PROBE, useClass: TypeormDatabaseProbe }],
})
export class HealthModule {}
