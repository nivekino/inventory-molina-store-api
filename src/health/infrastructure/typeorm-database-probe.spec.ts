import { beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Mocked } from '../../common/testing/mocked';
import type { DataSource } from 'typeorm';
import { TypeormDatabaseProbe } from './typeorm-database-probe';

type DataSourceMock = Mocked<Pick<DataSource, 'query'>>;

describe('TypeormDatabaseProbe', () => {
  let dataSource: DataSourceMock;
  let sonda: TypeormDatabaseProbe;

  beforeEach(() => {
    dataSource = { query: mock() };
    sonda = new TypeormDatabaseProbe(dataSource as unknown as DataSource);
  });

  it('responde true cuando el SELECT 1 contesta', async () => {
    dataSource.query.mockResolvedValue([{ '?column?': 1 }]);

    expect(await sonda.isReachable()).toBe(true);
  });

  /**
   * El mensaje del driver cita la cadena de conexion. La respuesta de salud es
   * publica (la consulta el healthcheck sin autenticarse), asi que el motivo se
   * reduce a un booleano y no sube a ninguna capa.
   */
  it('responde false cuando la consulta falla, sin lanzar ni propagar el motivo', async () => {
    dataSource.query.mockRejectedValue(new Error('postgres://usuario:clave@host'));

    expect(await sonda.isReachable()).toBe(false);
  });
});
