import { HttpException, HttpStatus } from '@nestjs/common';

/** Forma de los errores que produce body-parser (`express.json()`, `express.urlencoded()`). */
interface ErrorDelParser {
  type: string;
  status: number;
}

/** Mensajes por tipo de error del parser. Los que no esten aqui usan el generico. */
const MENSAJES_POR_TIPO: Record<string, string> = {
  'entity.parse.failed': 'El cuerpo de la peticion no es JSON valido.',
  'entity.too.large': 'El cuerpo de la peticion excede el tamano permitido.',
};

const MENSAJE_GENERICO = 'No se pudo leer el cuerpo de la peticion.';

function esErrorDelParser(error: unknown): error is ErrorDelParser {
  return (
    typeof error === 'object' &&
    error !== null &&
    'type' in error &&
    typeof error.type === 'string' &&
    'status' in error &&
    typeof error.status === 'number'
  );
}

/**
 * Traduce un error de body-parser a una `HttpException` con mensaje de negocio.
 *
 * Existe por un hallazgo del Nivel B del 2026-10-06 (docs/verifications.md
 * seccion 5): NestJS convierte el `SyntaxError` del parser en
 * `BadRequestException(err.message)`, y ese mensaje lo arma el motor de
 * JavaScript CITANDO EL INICIO DEL CUERPO recibido. Medido en los dos motores:
 * V8 (Node 24) dice `Unexpected token 'p', "password=n"... is not valid JSON` y
 * JavaScriptCore (Bun) dice `JSON Parse error: Unexpected identifier "password"`.
 * Sin esta traduccion, el inicio de un cuerpo malformado viajaria de vuelta al
 * cliente y, por el `HttpExceptionFilter`, a una linea del log en disco.
 *
 * Devuelve `undefined` para cualquier error que no venga del parser: esos los
 * clasifica el filtro global como siempre.
 */
export function traducirErrorDelParser(error: unknown): HttpException | undefined {
  if (!esErrorDelParser(error)) return undefined;
  const estado = error.status >= 400 && error.status < 600 ? error.status : HttpStatus.BAD_REQUEST;
  return new HttpException(MENSAJES_POR_TIPO[error.type] ?? MENSAJE_GENERICO, estado);
}

/**
 * Middleware de error de Express que se registra JUSTO despues de los parsers
 * (ver `configureApp`). Pasa a la siguiente capa la excepcion ya traducida; NestJS
 * deja intacta una `HttpException` y el filtro global la envuelve con el formato
 * estandar.
 *
 * Express reconoce un middleware de error por su ARIDAD (cuatro parametros):
 * `_req` y `_res` no se usan, pero no pueden quitarse.
 */
export function manejarErrorDelParser(
  error: unknown,
  _req: unknown,
  _res: unknown,
  next: (error: unknown) => void,
): void {
  next(traducirErrorDelParser(error) ?? error);
}
