import { describe, expect, it, mock } from 'bun:test';
import { HttpException } from '@nestjs/common';
import { manejarErrorDelParser, traducirErrorDelParser } from './body-parser-errors';

/**
 * Error con la forma que produce `express.json()` (body-parser): un `SyntaxError`
 * con `type`, `status` y `body`. El `message` lo arma el motor de JavaScript y
 * CITA EL INICIO DEL CUERPO recibido.
 */
function errorDeParseo(cuerpo: string): Error {
  let error: Error;
  try {
    JSON.parse(cuerpo);
    error = new SyntaxError('no deberia llegar aqui');
  } catch (e) {
    error = e as Error;
  }
  return Object.assign(error, { type: 'entity.parse.failed', status: 400, body: cuerpo });
}

describe('traducirErrorDelParser', () => {
  /**
   * Es la prueba negativa que justifica este archivo (docs/verifications.md
   * seccion 5): sin traduccion, NestJS responde `BadRequestException(err.message)`
   * y el mensaje del motor cita el inicio del cuerpo — al cliente y, por el
   * filtro, al log en disco. Medido en los dos motores, cada uno con su formato:
   *
   *   V8 (Node 24):          Unexpected token 'p', "password=n"... is not valid JSON
   *   JavaScriptCore (Bun):  JSON Parse error: Unexpected identifier "password"
   *
   * Por eso la prueba afirma lo que tienen en comun (el inicio del cuerpo), y no
   * el formato de uno: al migrar a Bun, la version que afirmaba el de V8 fallo.
   */
  it('el mensaje crudo del parser de JSON cita el inicio del cuerpo recibido', () => {
    expect(errorDeParseo('password=no-se-debe-ver').message).toContain('password');
  });

  it('traduce un JSON malformado a un 400 con mensaje de negocio, sin citar el cuerpo', () => {
    const traducido = traducirErrorDelParser(errorDeParseo('password=no-se-debe-ver'));

    expect({
      estado: traducido?.getStatus(),
      mensaje: traducido?.message,
    }).toEqual({ estado: 400, mensaje: 'El cuerpo de la peticion no es JSON valido.' });
  });

  it('traduce un cuerpo que excede el limite a un 413', () => {
    const error = Object.assign(new Error('request entity too large'), {
      type: 'entity.too.large',
      status: 413,
    });

    expect(traducirErrorDelParser(error)?.getStatus()).toBe(413);
  });

  it('traduce cualquier otro error del parser a su estado con un mensaje generico', () => {
    const error = Object.assign(new Error('unsupported charset "X-MAYA"'), {
      type: 'charset.unsupported',
      status: 415,
    });

    expect({
      estado: traducirErrorDelParser(error)?.getStatus(),
      mensaje: traducirErrorDelParser(error)?.message,
    }).toEqual({ estado: 415, mensaje: 'No se pudo leer el cuerpo de la peticion.' });
  });

  /**
   * Un error que no viene del parser no se toca: lo clasifica el
   * `HttpExceptionFilter` como siempre (p. ej. un 500 sin detalle).
   */
  it('no traduce un error que no viene del parser', () => {
    expect(traducirErrorDelParser(new Error('otra cosa'))).toBeUndefined();
  });

  it('no traduce un valor que no es un objeto', () => {
    expect(traducirErrorDelParser('una cadena suelta')).toBeUndefined();
  });
});

describe('manejarErrorDelParser', () => {
  it('pasa a la siguiente capa la excepcion traducida, no el error original', () => {
    const next = mock<(error: unknown) => void>();

    manejarErrorDelParser(errorDeParseo('{malo'), undefined, undefined, next);

    expect(next.mock.calls[0]?.[0]).toBeInstanceOf(HttpException);
  });

  it('pasa intacto un error que no viene del parser', () => {
    const next = mock<(error: unknown) => void>();
    const original = new Error('otra cosa');

    manejarErrorDelParser(original, undefined, undefined, next);

    expect(next).toHaveBeenCalledWith(original);
  });
});
