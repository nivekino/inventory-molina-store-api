import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { esquemaSwaggerSalida } from '../../common/swagger/zod-swagger';
import { SERVICE_NAME } from '../../config/service.constants';
import { CheckHealthUseCase } from '../application/check-health.use-case';
import { healthSchema, type HealthDto } from './dto/health.dto';

/**
 * Adaptador HTTP del caso de uso de salud. Sin logica propia: invoca el caso de
 * uso y traduce su resultado al contrato publico.
 *
 * Devuelve el DTO desnudo: el `ResponseInterceptor` global lo envuelve en
 * `{ statusCode, message, resource, isError }`. Envolverlo aqui produciria doble
 * envoltura.
 */
@ApiTags('estado')
@Controller()
export class HealthController {
  constructor(private readonly checkHealth: CheckHealthUseCase) {}

  @Get()
  @ApiOperation({ summary: 'Estado de la API y de su conexion a PostgreSQL' })
  @ApiResponse({ status: 200, schema: esquemaSwaggerSalida(healthSchema) })
  async check(): Promise<HealthDto> {
    const reporte = await this.checkHealth.execute();
    return {
      msg: 'API de inventario operativa',
      service: SERVICE_NAME,
      database: reporte.database,
    };
  }
}
