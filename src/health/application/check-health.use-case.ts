import { Inject, Injectable } from '@nestjs/common';
import { DATABASE_PROBE, type DatabaseProbe } from './ports/database-probe.port';

/** Estado de la base, tal como lo entiende el caso de uso. */
export type DatabaseStatus = 'up' | 'down';

/** Resultado del caso de uso. Presentation decide como se publica. */
export interface HealthReport {
  database: DatabaseStatus;
}

/**
 * Caso de uso: informar si el servicio esta completo, no solo vivo.
 *
 * Comprueba la base de verdad en vez de devolver siempre "ok": una API que
 * responde 200 sin poder consultar nada pasa el healthcheck del contenedor y
 * falla en la primera peticion real. El estado se reporta como DATO y no como
 * error, para que quien lo consuma distinga "el proceso vive" de "el servicio
 * sirve".
 *
 * Depende del puerto `DatabaseProbe`, no de TypeORM: por eso su prueba no
 * necesita ni una base ni un mock del ORM.
 */
@Injectable()
export class CheckHealthUseCase {
  constructor(
    // `type` en el import es OBLIGATORIO aqui: con `isolatedModules` y
    // `emitDecoratorMetadata`, una interfaz en una firma decorada debe importarse
    // como tipo (TS1272). Lo contrario aplica a las CLASES inyectadas: esas nunca
    // van con `type`, porque el metadato necesita el valor en runtime.
    @Inject(DATABASE_PROBE)
    private readonly databaseProbe: DatabaseProbe,
  ) {}

  async execute(): Promise<HealthReport> {
    const responde = await this.databaseProbe.isReachable();
    return { database: responde ? 'up' : 'down' };
  }
}
