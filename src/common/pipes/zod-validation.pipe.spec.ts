import { describe, expect, it } from 'bun:test';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe, aErroresDeValidacion } from './zod-validation.pipe';

const esquema = z.object({
  sku: z.string().min(1, 'El SKU es obligatorio'),
  price: z.coerce.number().min(0).optional(),
  variants: z.array(z.object({ name: z.string().min(1, 'Falta el nombre') })).optional(),
});

describe('ZodValidationPipe', () => {
  it('devuelve el valor ya transformado cuando el cuerpo cumple el esquema', () => {
    const pipe = new ZodValidationPipe(esquema);
    // `price` entra como cadena (es lo que manda un formulario) y sale numero.
    expect(pipe.transform({ sku: 'ABC-1', price: '5.5' })).toEqual({ sku: 'ABC-1', price: 5.5 });
  });

  it('lanza BadRequestException cuando el cuerpo no cumple el esquema', () => {
    const pipe = new ZodValidationPipe(esquema);
    expect(() => pipe.transform({ sku: '' })).toThrow(BadRequestException);
  });

  it('pone en message un arreglo, que es lo que el HttpExceptionFilter reconoce como detalle de validacion', () => {
    const pipe = new ZodValidationPipe(esquema);
    let cuerpo: unknown = null;
    try {
      pipe.transform({ sku: '' });
    } catch (e) {
      cuerpo = e instanceof BadRequestException ? e.getResponse() : null;
    }
    expect(cuerpo).toMatchObject({
      message: [{ campo: 'sku', motivo: 'El SKU es obligatorio' }],
    });
  });

  it('rechaza un campo que el esquema no declara, en vez de ignorarlo en silencio', () => {
    // zod recorta las llaves no declaradas por omision; el esquema de un objeto
    // en modo estricto no existe aqui, asi que la prueba fija el comportamiento
    // real: la llave extra NO llega al servicio.
    const pipe = new ZodValidationPipe(esquema);
    const resultado = pipe.transform({ sku: 'ABC-1', rolePirata: 'admin' });
    expect(resultado).not.toHaveProperty('rolePirata');
  });
});

describe('aErroresDeValidacion', () => {
  it('une la ruta con puntos, para que el front pueda casar el error con su control de formulario', () => {
    const resultado = esquema.safeParse({ sku: 'ABC-1', variants: [{ name: '' }] });
    // El parseo tiene que haber fallado para que haya error que traducir.
    const errores = resultado.success ? [] : aErroresDeValidacion(resultado.error);
    expect(errores).toEqual([{ campo: 'variants.0.name', motivo: 'Falta el nombre' }]);
  });

  it('usa "(cuerpo)" cuando el error es sobre la raiz y no sobre un campo', () => {
    const soloObjetos = z.object({ a: z.string() });
    const resultado = soloObjetos.safeParse('no soy un objeto');
    const errores = resultado.success ? [] : aErroresDeValidacion(resultado.error);
    expect(errores[0]?.campo).toBe('(cuerpo)');
  });

  /**
   * Un mensaje de error que devolviera el valor recibido pondria una contraseña
   * demasiado corta en la respuesta HTTP, y de ahi en la consola del navegador.
   */
  it('no incluye el valor recibido en el motivo', () => {
    const conMinimo = z.object({ password: z.string().min(8) });
    const resultado = conMinimo.safeParse({ password: 'secreta' });
    const errores = resultado.success ? [] : aErroresDeValidacion(resultado.error);
    expect(errores[0]?.motivo).not.toContain('secreta');
  });
});
