import { beforeEach, describe, expect, it, mock, type Mock } from 'bun:test';
import { BadRequestException, HttpException, HttpStatus, type LoggerService } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { DomainError } from '../domain/domain-error';
import type { Mocked } from '../testing/mocked';
import { HttpExceptionFilter } from './http-exception.filter';
import type { ApiResponse } from '../interfaces/api-response.interface';

type LoggerMock = Mocked<Pick<LoggerService, 'error'>>;

/**
 * Host de Express simulado: captura el cuerpo y el status de la respuesta.
 *
 * `headersSent` y `destroy` existen por las descargas en flujo: una respuesta que
 * ya empezo a escribir un archivo NO admite `response.status().json()`. Por
 * omision `headersSent` es `false`, que es el caso de todos los endpoints que
 * responden JSON.
 */
function crearHost(opciones: { headersSent?: boolean; originalUrl?: string } = {}): {
  host: ArgumentsHost;
  json: Mock<(cuerpo: ApiResponse) => unknown>;
  status: Mock<(codigo: number) => { json: Mock<(cuerpo: ApiResponse) => unknown> }>;
  destroy: Mock<() => void>;
} {
  const json = mock<(cuerpo: ApiResponse) => unknown>();
  const status = mock<(codigo: number) => { json: typeof json }>(() => ({ json }));
  const destroy = mock<() => void>();
  // `url` es relativa al punto de montaje de Express (dentro del router del 404
  // de NestJS pierde el prefijo `/api`); `originalUrl` es la ruta completa.
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status, destroy, headersSent: opciones.headersSent ?? false }),
      getRequest: () => ({
        method: 'POST',
        url: '/products',
        originalUrl: opciones.originalUrl ?? '/api/products',
      }),
    }),
  } as unknown as ArgumentsHost;
  return { host, json, status, destroy };
}

/**
 * `QueryFailedError` con el `driverError` que produce el driver `pg`. Es el
 * objeto real: el codigo de PostgreSQL y el nombre de la restriccion son lo que
 * el filtro usa para decidir.
 */
function errorDePostgres(code: string, constraint: string, detail: string): QueryFailedError {
  const error = new QueryFailedError('INSERT INTO products ...', [], new Error(detail));
  Object.assign(error, { driverError: { code, constraint, detail } });
  return error;
}

/** Errores de negocio de ejemplo, uno por categoria. Viven aqui y no en un dominio real. */
class RecursoInexistente extends DomainError {
  readonly kind = 'not_found';
  constructor() {
    super('El producto no existe.');
  }
}

class SkuRepetido extends DomainError {
  readonly kind = 'conflict';
  constructor() {
    super('Ya existe un producto con ese SKU.');
  }
}

class ExistenciaInsuficiente extends DomainError {
  readonly kind = 'business_rule';
  constructor() {
    super('No hay piezas suficientes en existencia.');
  }
}

describe('HttpExceptionFilter', () => {
  let logger: LoggerMock;
  let filtro: HttpExceptionFilter;

  beforeEach(() => {
    logger = { error: mock() };
    filtro = new HttpExceptionFilter(logger as unknown as LoggerService);
  });

  it('estandariza una HttpException con cuerpo de texto como { statusCode, message, isError: true }', () => {
    const { host, json, status } = crearHost();
    filtro.catch(new HttpException('Recurso no encontrado', HttpStatus.NOT_FOUND), host);

    expect(json).toHaveBeenCalledWith({
      statusCode: 404,
      message: 'Recurso no encontrado',
      resource: undefined,
      isError: true,
    });
    expect(status).toHaveBeenCalledWith(404);
  });

  it('mueve el detalle de validacion a resource.errors y deja un message generico', () => {
    const { host, json } = crearHost();
    const detalle = [{ campo: 'sku', motivo: 'El SKU es obligatorio' }];
    filtro.catch(new BadRequestException({ message: detalle }), host);

    expect(json).toHaveBeenCalledWith({
      statusCode: 400,
      message: 'Validacion fallida',
      resource: { errors: detalle },
      isError: true,
    });
  });

  /**
   * La regla de dependencia prohibe que domain y application lancen excepciones
   * HTTP. Esta es la otra mitad del contrato: lo que ellos lanzan llega al
   * cliente con el codigo correcto y con su mensaje de negocio.
   */
  it('traduce un DomainError not_found a un 404 con su mensaje de negocio', () => {
    const { host, json, status } = crearHost();
    filtro.catch(new RecursoInexistente(), host);

    expect(json).toHaveBeenCalledWith({
      statusCode: 404,
      message: 'El producto no existe.',
      resource: undefined,
      isError: true,
    });
    expect(status).toHaveBeenCalledWith(404);
  });

  it('traduce un DomainError conflict a un 409', () => {
    const { host, status } = crearHost();
    filtro.catch(new SkuRepetido(), host);

    expect(status).toHaveBeenCalledWith(409);
  });

  /**
   * 422 y no 400: la peticion esta bien formada (paso la validacion de zod) y es
   * el estado del negocio el que la rechaza. Distinguirlos le dice al front si
   * debe marcar un campo del formulario o mostrar un aviso.
   */
  it('traduce un DomainError business_rule a un 422', () => {
    const { host, status } = crearHost();
    filtro.catch(new ExistenciaInsuficiente(), host);

    expect(status).toHaveBeenCalledWith(422);
  });

  it('registra en el log el nombre de la clase del DomainError, para encontrar el caso en el codigo', () => {
    const { host } = crearHost();
    filtro.catch(new SkuRepetido(), host);

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('SkuRepetido'));
  });

  /**
   * La unicidad la impone la base, no una comprobacion previa: con un SELECT antes
   * del INSERT, dos altas simultaneas pasan las dos validaciones y una revienta
   * con un 500. Esta prueba fija que la violacion se traduce a un 409.
   */
  it('traduce una violacion de restriccion unica a un 409 con mensaje generico', () => {
    const { host, json } = crearHost();
    filtro.catch(
      errorDePostgres('23505', 'uq_products_sku', 'Key (sku)=(ABC-1) already exists.'),
      host,
    );

    expect(json).toHaveBeenCalledWith({
      statusCode: 409,
      message: 'El registro duplica un valor que debe ser unico.',
      resource: undefined,
      isError: true,
    });
  });

  /**
   * El `detail` del driver cita el VALOR que choco. En otra tabla ese valor podria
   * ser el dato de una persona: no viaja ni al cliente ni al log, que solo lleva
   * el nombre de la restriccion.
   */
  it('no envia al cliente ni al log el valor que cita el detalle de la restriccion', () => {
    const { host, json } = crearHost();
    filtro.catch(
      errorDePostgres('23505', 'uq_customers_phone', 'Key (phone)=(5512345678) already exists.'),
      host,
    );

    const cuerpo = JSON.stringify(json.mock.calls[0]?.[0]);
    const registrado = JSON.stringify(logger.error.mock.calls);
    expect(`${cuerpo} ${registrado}`).not.toContain('5512345678');
  });

  it('traduce una violacion de llave foranea a un 409', () => {
    const { host, json } = crearHost();
    filtro.catch(errorDePostgres('23503', 'fk_stock_movements_product', 'detalle'), host);

    expect(json).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 409, isError: true }));
  });

  it('traduce una violacion de CHECK a un 400', () => {
    const { host, json } = crearHost();
    filtro.catch(errorDePostgres('23514', 'ck_products_price', 'detalle'), host);

    expect(json).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400, isError: true }));
  });

  it('no devuelve al cliente el mensaje interno de un error de PostgreSQL desconocido', () => {
    const { host, json } = crearHost();
    filtro.catch(errorDePostgres('42P01', 'ninguna', 'relation "secreta" does not exist'), host);

    const cuerpo = json.mock.calls[0]?.[0];
    expect(cuerpo?.message).toBe('Error interno del servidor');
  });

  it('registra en el log el detalle interno que no devuelve al cliente', () => {
    const { host } = crearHost();
    filtro.catch(errorDePostgres('42P01', 'ninguna', 'relation "secreta" does not exist'), host);

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('POST /api/products -> 500'));
  });

  /**
   * Hallazgo del Nivel B del 2026-10-06: con `request.url` el log decia
   * `GET /ruta-que-no-existe` para una peticion a `/api/ruta-que-no-existe`.
   */
  it('registra la ruta completa de la peticion, no la relativa al montaje de Express', () => {
    const { host } = crearHost();
    filtro.catch(new Error('x'), host);

    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/^POST \/api\/products -> /));
  });

  /**
   * La cadena de consulta puede traer datos de una persona (`?buscar=Juan Perez`,
   * `?telefono=...`), y el log se queda en disco. Se registra solo la ruta.
   */
  it('no registra la cadena de consulta, que puede traer datos de una persona', () => {
    const { host } = crearHost({ originalUrl: '/api/customers?telefono=5512345678' });
    filtro.catch(new Error('x'), host);

    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('5512345678');
  });

  it('no devuelve al cliente el message de un Error no controlado', () => {
    const { host, json } = crearHost();
    filtro.catch(new Error('conexion a postgres://usuario:clave@host fallida'), host);

    const cuerpo = json.mock.calls[0]?.[0];
    expect(cuerpo?.message).toBe('Error interno del servidor');
  });

  it('responde 500 cuando se lanza un valor que no es un Error', () => {
    const { host, json } = crearHost();
    filtro.catch('una cadena suelta', host);

    expect(json).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 500, isError: true }));
  });

  /**
   * Con las cabeceras ya enviadas, `response.status(...).json(...)` no responde un
   * 500: revienta DENTRO del propio filtro (`ERR_HTTP_HEADERS_SENT`) y el cliente
   * se queda con un archivo truncado que dice HTTP 200. Leccion medida en
   * arancode-api: Excel abre el archivo con menos filas y nadie nota que fallo.
   */
  it('con las cabeceras ya enviadas registra y destruye la respuesta en vez de intentar escribir JSON', () => {
    const { host, status, destroy } = crearHost({ headersSent: true });

    filtro.catch(new Error('la descarga se corto a media escritura'), host);

    expect(status).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('POST /api/products'));
  });
});
