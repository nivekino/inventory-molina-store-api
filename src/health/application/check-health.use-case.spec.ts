import { beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Mocked } from '../../common/testing/mocked';
import { CheckHealthUseCase } from './check-health.use-case';
import type { DatabaseProbe } from './ports/database-probe.port';

type DatabaseProbeMock = Mocked<DatabaseProbe>;

describe('CheckHealthUseCase', () => {
  let probe: DatabaseProbeMock;
  let casoDeUso: CheckHealthUseCase;

  beforeEach(() => {
    probe = { isReachable: mock() };
    casoDeUso = new CheckHealthUseCase(probe);
  });

  it('reporta la base como up cuando el puerto confirma que responde', async () => {
    probe.isReachable.mockResolvedValue(true);

    expect(await casoDeUso.execute()).toEqual({ database: 'up' });
  });

  /**
   * El estado se reporta en el resultado, no como excepcion: asi el orquestador
   * distingue "el proceso vive" de "el servicio esta completo", y el contenedor
   * no se reinicia en bucle mientras la base termina de arrancar.
   */
  it('reporta la base como down cuando el puerto dice que no responde, sin lanzar', async () => {
    probe.isReachable.mockResolvedValue(false);

    expect(await casoDeUso.execute()).toEqual({ database: 'down' });
  });
});
