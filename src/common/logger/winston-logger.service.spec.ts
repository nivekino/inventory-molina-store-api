import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Mocked } from '../testing/mocked';
import { WinstonLoggerService, type WinstonLike } from './winston-logger.service';
import { buildWinstonOptions } from './winston.config';

type WinstonMock = Mocked<Pick<WinstonLike, 'log'>>;

describe('WinstonLoggerService', () => {
  let winston: WinstonMock;
  let logger: WinstonLoggerService;

  beforeEach(() => {
    winston = { log: mock() };
    logger = new WinstonLoggerService(winston);
  });

  it('registra log como nivel info', () => {
    logger.log('arranque completo');

    expect(winston.log).toHaveBeenCalledWith('info', 'arranque completo');
  });

  it('registra error como nivel error', () => {
    logger.error('fallo la consulta');

    expect(winston.log).toHaveBeenCalledWith('error', 'fallo la consulta');
  });

  it('registra warn, debug y verbose en su nivel', () => {
    logger.warn('a');
    logger.debug('b');
    logger.verbose('c');

    expect(winston.log.mock.calls.map((c) => c[0])).toEqual(['warn', 'debug', 'verbose']);
  });

  /**
   * Los niveles `npm` de winston no incluyen `fatal`. Se registra como `error`
   * con un metadato, en vez de agregar un nivel nuevo a `winston.config.ts`
   * (archivo transversal) y romper el parseo de los logs historicos.
   */
  it('registra fatal como error con el metadato fatal en true', () => {
    logger.fatal('no se pudo abrir el puerto');

    expect(winston.log).toHaveBeenCalledWith('error', 'no se pudo abrir el puerto', {
      fatal: true,
    });
  });

  it('adjunta como context el ultimo parametro cuando es una cadena', () => {
    // NestJS invoca `log(message, context)`.
    logger.log('mensaje', 'ProductsService');

    expect(winston.log).toHaveBeenCalledWith('info', 'mensaje', { context: 'ProductsService' });
  });

  it('adjunta stack y context cuando NestJS invoca error(message, stack, context)', () => {
    logger.error('fallo', 'Error: x\n  at y', 'ProductsService');

    expect(winston.log).toHaveBeenCalledWith('error', 'fallo', {
      stack: 'Error: x\n  at y',
      context: 'ProductsService',
    });
  });

  it('no adjunta metadatos cuando no hay parametros opcionales', () => {
    logger.log('mensaje');

    expect(winston.log).toHaveBeenCalledWith('info', 'mensaje');
  });

  /**
   * Seguridad de datos: winston escribe a archivo rotado, asi que lo que se
   * loguea QUEDA EN DISCO. Un `JSON.stringify(message)` comodo convertiria
   * cualquier objeto de dominio — con correos, codigos, lo que traiga — en una
   * linea persistida.
   */
  it('de un Error registra su message y no el objeto serializado', () => {
    logger.error(new Error('conexion a postgres fallida'));

    expect(winston.log).toHaveBeenCalledWith('error', 'conexion a postgres fallida');
  });

  it('no serializa un objeto arbitrario a JSON al registrarlo', () => {
    logger.log({ email: 'persona@example.com', clave: 'secreta' });

    const mensaje = winston.log.mock.calls[0]?.[1];
    expect(mensaje).not.toContain('persona@example.com');
  });
});

describe('buildWinstonOptions', () => {
  const entornoOriginal = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = entornoOriginal;
  });

  it('usa nivel debug en desarrollo', () => {
    process.env.NODE_ENV = 'development';

    expect(buildWinstonOptions().level).toBe('debug');
  });

  it('usa nivel info en produccion', () => {
    process.env.NODE_ENV = 'production';

    expect(buildWinstonOptions().level).toBe('info');
  });

  it('declara tres transportes: consola y dos archivos rotados', () => {
    const transportes = buildWinstonOptions().transports;

    expect(Array.isArray(transportes) ? transportes : []).toHaveLength(3);
  });

  /**
   * Un metadato de mas en `defaultMeta` va a TODAS las lineas de todos los
   * archivos rotados. Esta prueba fija que por omision solo se adjunta el
   * servicio y el host — nada que identifique a una persona.
   */
  it('no agrega por omision mas metadatos que el servicio y el host', () => {
    const meta = buildWinstonOptions().defaultMeta as Record<string, unknown> | undefined;

    expect(Object.keys(meta ?? {}).sort()).toEqual(['hostname', 'service']);
  });

  it('identifica el servicio como inventory-molina-store-api en cada linea', () => {
    const meta = buildWinstonOptions().defaultMeta as { service?: string } | undefined;

    expect(meta?.service).toBe('inventory-molina-store-api');
  });
});
