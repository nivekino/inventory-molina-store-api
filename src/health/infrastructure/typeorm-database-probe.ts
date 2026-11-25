import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { DatabaseProbe } from '../application/ports/database-probe.port';

/**
 * Adaptador de `DatabaseProbe` sobre TypeORM/PostgreSQL.
 *
 * Es la UNICA pieza de la feature que sabe que hay una base relacional detras.
 * Cambiar de tecnologia es escribir otro adaptador y enlazarlo en el modulo; el
 * caso de uso y el controlador no se enteran.
 */
@Injectable()
export class TypeormDatabaseProbe implements DatabaseProbe {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /**
   * `SELECT 1` contra PostgreSQL.
   *
   * El motivo del fallo NO se propaga: el error del driver cita la cadena de
   * conexion, y la respuesta de salud es publica. Se traduce a un booleano aqui,
   * que es todo lo que el caso de uso necesita saber.
   */
  async isReachable(): Promise<boolean> {
    try {
      await this.dataSource.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
}
