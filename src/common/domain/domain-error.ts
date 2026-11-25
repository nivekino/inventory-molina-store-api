/**
 * Categoria de un error de negocio. Es TODO lo que la capa HTTP necesita saber
 * para elegir el codigo de estado; la traduccion vive en `HttpExceptionFilter`.
 *
 * - `not_found`: lo que se pidio no existe (404).
 * - `conflict`: choca con el estado actual, p. ej. un SKU que ya existe (409).
 * - `business_rule`: la peticion esta bien formada pero viola una regla de
 *   negocio, p. ej. sacar mas piezas de las que hay en existencia (422).
 */
export type DomainErrorKind = 'not_found' | 'conflict' | 'business_rule';

/**
 * Error de negocio, independiente del framework.
 *
 * Existe por la regla de dependencia de la arquitectura limpia: `domain` y
 * `application` no pueden lanzar `NotFoundException` ni ninguna otra excepcion
 * HTTP de NestJS (el lint lo impide), porque eso ataria las reglas del negocio
 * al protocolo que hoy las sirve. Lanzan una subclase de este error y el filtro
 * global la traduce a HTTP.
 *
 * ⚠️ El `message` SI llega al cliente: es un mensaje de negocio para la persona
 * que usa el sistema. Nunca debe citar datos sensibles (costos de proveedor,
 * datos de contacto, credenciales) ni detalle interno.
 *
 * Cada caso concreto se declara como subclase en el `domain/` de su feature:
 *
 * ```ts
 * export class ProductNotFoundError extends DomainError {
 *   readonly kind = 'not_found';
 *   constructor() {
 *     super('El producto no existe.');
 *   }
 * }
 * ```
 */
export abstract class DomainError extends Error {
  abstract readonly kind: DomainErrorKind;

  protected constructor(message: string) {
    super(message);
    // `new.target` y no un literal: cada subclase queda con su propio nombre en
    // el log y en las trazas, sin tener que declararlo a mano.
    this.name = new.target.name;
  }
}
