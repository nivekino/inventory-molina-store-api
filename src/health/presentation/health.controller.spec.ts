import { beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Mocked } from '../../common/testing/mocked';
import type { CheckHealthUseCase } from '../application/check-health.use-case';
import { HealthController } from './health.controller';
import { healthSchema } from './dto/health.dto';

type CheckHealthMock = Mocked<Pick<CheckHealthUseCase, 'execute'>>;

describe('HealthController', () => {
  let casoDeUso: CheckHealthMock;
  let controlador: HealthController;

  beforeEach(() => {
    casoDeUso = { execute: mock() };
    controlador = new HealthController(casoDeUso as unknown as CheckHealthUseCase);
  });

  /**
   * El nombre del servicio es lo que reconocen el healthcheck del contenedor y el
   * smoke de CI. Se afirma el literal, no la constante: una prueba que comparara
   * contra `SERVICE_NAME` pasaria aunque alguien lo cambiara.
   */
  it('publica el estado de la base con el nombre del servicio que espera el smoke de CI', async () => {
    casoDeUso.execute.mockResolvedValue({ database: 'up' });

    expect(await controlador.check()).toEqual({
      msg: 'API de inventario operativa',
      service: 'inventory-molina-store-api',
      database: 'up',
    });
  });

  it('publica database down cuando el caso de uso la reporta asi', async () => {
    casoDeUso.execute.mockResolvedValue({ database: 'down' });

    const resultado = await controlador.check();

    expect(resultado.database).toBe('down');
  });

  /**
   * Devuelve el DTO desnudo y con la forma de su contrato: si devolviera su propio
   * envoltorio, el `ResponseInterceptor` global lo envolveria por segunda vez.
   */
  it('devuelve exactamente la forma del contrato publicado, sin envoltorio propio', async () => {
    casoDeUso.execute.mockResolvedValue({ database: 'up' });

    const resultado = await controlador.check();

    expect(healthSchema.strict().safeParse(resultado).success).toBe(true);
  });
});
