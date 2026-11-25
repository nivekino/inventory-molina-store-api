import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import type { LoggerService } from '@nestjs/common';
import type { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { DomainError, type DomainErrorKind } from '../domain/domain-error';
import { APP_LOGGER } from '../logger/logger.tokens';
import { ApiResponse } from '../interfaces/api-response.interface';

/** Resultado de clasificar una excepcion: lo que sale al cliente y lo que va al log. */
interface Clasificacion {
  statusCode: number;
  message: string;
  resource?: unknown;
  mensajeInterno: string;
}

/**
 * Codigo HTTP de cada categoria de error de negocio. Es un `Record` sobre la
 * union completa: si se agrega una categoria a `DomainErrorKind` y no se mapea
 * aqui, el compilador lo marca en vez de dejarla caer a un 500.
 */
const ESTADO_POR_CATEGORIA: Record<DomainErrorKind, HttpStatus> = {
  not_found: HttpStatus.NOT_FOUND,
  conflict: HttpStatus.CONFLICT,
  business_rule: HttpStatus.UNPROCESSABLE_ENTITY,
};

/**
 * Estrecha una excepcion a un error de consulta de TypeORM.
 *
 * `QueryFailedError` es generico, y un `instanceof` en linea lo estrecha a
 * `QueryFailedError<any>`: pasarlo a un metodo tipado dispara
 * `no-unsafe-argument` — el `any` viajaria sin que nadie lo note. Este predicado
 * declara el tipo estrechado de forma explicita y acota el `any` a una linea.
 */
function esErrorDeConsulta(exception: unknown): exception is QueryFailedError {
  return exception instanceof QueryFailedError;
}

/**
 * Ruta de la peticion para el log: COMPLETA y SIN cadena de consulta.
 *
 * - `originalUrl` y no `url`: dentro de un router montado (como el del 404 de
 *   NestJS) Express le quita a `url` el punto de montaje, y el log decia
 *   `GET /ruta` para una peticion a `/api/ruta`. Medido en el Nivel B del
 *   2026-10-06.
 * - Sin la consulta: `?buscar=Juan Perez` o `?telefono=...` son datos de una
 *   persona, y el log se queda en disco.
 */
function rutaSinConsulta(request: Request): string {
  const ruta = request.originalUrl || request.url;
  return ruta.split('?', 1)[0] ?? ruta;
}

/**
 * Filtro global que estandariza los errores como
 * `{ statusCode, message, resource?, isError: true }` y los registra.
 *
 * Seguridad de datos: solo se registran metodo, ruta (sin consulta), status y
 * mensaje. NUNCA el cuerpo de la peticion (puede traer datos de una persona), ni
 * la cadena de consulta, ni las cabeceras (la cookie de sesion), ni secretos, ni
 * la cadena de conexion. El mensaje interno de
 * una excepcion no controlada — sobre todo del driver de PostgreSQL, que cita el
 * valor de la fila que fallo — va UNICAMENTE al log; al cliente le llega siempre
 * el literal generico.
 *
 * Es cerrado a modificacion: no conoce ninguna feature. Los mensajes de negocio
 * llegan como `DomainError` (los lanza el dominio o el caso de uso), y una
 * restriccion de la base que merezca un mensaje propio la traduce el ADAPTADOR de
 * infraestructura que la conoce, convirtiendola en un `DomainError`. Las ramas de
 * PostgreSQL de abajo son la red de seguridad generica, no el lugar para
 * mensajes por restriccion.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  constructor(
    @Inject(APP_LOGGER)
    private readonly logger: LoggerService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { statusCode, message, resource, mensajeInterno } = this.clasificar(exception);

    const body: ApiResponse = {
      statusCode,
      message,
      resource,
      isError: true,
    };

    this.logger.error(
      `${request.method} ${rutaSinConsulta(request)} -> ${statusCode}: ${mensajeInterno}`,
    );

    // Cabeceras ya enviadas: la respuesta empezo a escribirse (una descarga en
    // flujo) y este formato de error YA NO EXISTE para ella. `status().json()`
    // aqui no responde un 500: revienta dentro del propio filtro
    // (ERR_HTTP_HEADERS_SENT) y el cliente se queda con un archivo truncado que
    // dice HTTP 200. Se aborta la conexion para que la transferencia se vea
    // incompleta, que es lo unico que queda por decir despues del primer byte.
    // El error ya se registro arriba. (Leccion medida en arancode-api con la
    // exportacion a Excel.)
    if (response.headersSent) {
      response.destroy();
      return;
    }

    response.status(statusCode).json(body);
  }

  /**
   * Tabla de decision de cinco ramas: `DomainError`, `HttpException`, error de
   * restriccion de PostgreSQL, `Error` no controlado y cualquier otro valor
   * lanzado. `DomainError` va primero porque tambien es un `Error`.
   */
  private clasificar(exception: unknown): Clasificacion {
    if (exception instanceof DomainError) {
      return this.deDomainError(exception);
    }

    if (exception instanceof HttpException) {
      return this.deHttpException(exception);
    }

    if (esErrorDeConsulta(exception)) {
      return this.deQueryFailed(exception);
    }

    if (exception instanceof Error) {
      // El message real del Error NUNCA sale por la respuesta: solo al log.
      return {
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Error interno del servidor',
        mensajeInterno: exception.message,
      };
    }

    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Error interno del servidor',
      mensajeInterno: 'Se lanzo un valor que no es Error',
    };
  }

  /**
   * El `message` de un `DomainError` es un mensaje de negocio pensado para quien
   * usa el sistema, asi que si viaja al cliente. El log lleva ademas el nombre de
   * la clase, que es lo que permite buscar el caso en el codigo.
   */
  private deDomainError(exception: DomainError): Clasificacion {
    return {
      statusCode: ESTADO_POR_CATEGORIA[exception.kind],
      message: exception.message,
      mensajeInterno: `${exception.name}: ${exception.message}`,
    };
  }

  private deHttpException(exception: HttpException): Clasificacion {
    const statusCode = exception.getStatus();
    const res = exception.getResponse();

    if (typeof res === 'string') {
      return { statusCode, message: res, mensajeInterno: res };
    }

    if (typeof res === 'object' && 'message' in res) {
      const { message: detalle } = res;
      if (Array.isArray(detalle)) {
        // Detalle de validacion: los mensajes de zod nombran el campo y la
        // restriccion, no el valor recibido (ver ZodValidationPipe).
        return {
          statusCode,
          message: 'Validacion fallida',
          resource: { errors: detalle },
          mensajeInterno: 'Validacion fallida',
        };
      }
      const message = typeof detalle === 'string' ? detalle : exception.message;
      return { statusCode, message, mensajeInterno: message };
    }

    return { statusCode, message: exception.message, mensajeInterno: exception.message };
  }

  /**
   * Red de seguridad para errores de restriccion de PostgreSQL que ningun
   * adaptador tradujo.
   *
   * La unicidad la garantiza la BASE, no una comprobacion previa: un SELECT antes
   * del INSERT no protege contra dos altas simultaneas. Sin esta rama el usuario
   * veria un 500 generico en vez de un 409. El mensaje es generico a proposito:
   * el `detail` del driver cita el valor de la fila que fallo
   * (`Key (sku)=(ABC-1) already exists`) y se queda en el log como nombre de
   * restriccion, nunca en la respuesta.
   */
  private deQueryFailed(exception: QueryFailedError): Clasificacion {
    const driver = exception.driverError as { code?: string; constraint?: string } | undefined;
    const codigo = driver?.code;
    const restriccion = driver?.constraint ?? '(sin nombre)';

    // 23505 = unique_violation, 23503 = foreign_key_violation, 23514 = check_violation.
    if (codigo === '23505') {
      return {
        statusCode: HttpStatus.CONFLICT,
        message: 'El registro duplica un valor que debe ser unico.',
        mensajeInterno: `unique_violation ${restriccion}`,
      };
    }
    if (codigo === '23503') {
      return {
        statusCode: HttpStatus.CONFLICT,
        message: 'El registro hace referencia a otro que no existe o que todavia se usa.',
        mensajeInterno: `foreign_key_violation ${restriccion}`,
      };
    }
    if (codigo === '23514') {
      return {
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'El registro no cumple una restriccion del esquema.',
        mensajeInterno: `check_violation ${restriccion}`,
      };
    }

    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Error interno del servidor',
      mensajeInterno: `QueryFailedError ${codigo ?? '(sin codigo)'}: ${exception.message}`,
    };
  }
}
